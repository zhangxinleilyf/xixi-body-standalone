"""Bounded HTTPS transport for administrator-configured AI providers."""
import http.client
import ipaddress
import json
import queue
import socket
import ssl
import threading
import time
from urllib.parse import urlsplit

MAX_PAYLOAD = 15 * 1024 * 1024
MAX_RESPONSE = 25 * 1024 * 1024
_DNS_SLOTS = threading.BoundedSemaphore(16)


class UpstreamError(Exception):
    """Only expose safe, application-owned messages, never upstream content."""

    def __init__(self, code, message, *, retryable=False, cooldown=0):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.cooldown = cooldown


def endpoint(url, *, base=False):
    try:
        u = urlsplit(url)
        if (u.scheme != 'https' or not u.hostname or u.username is not None
                or u.password is not None or u.fragment or (base and u.query)
                or '\\' in url or any(ord(c) < 32 for c in url)):
            raise ValueError
        port = u.port or 443
        if not 1 <= port <= 65535:
            raise ValueError
        return u
    except (ValueError, TypeError):
        raise UpstreamError(400, 'AI 服务地址必须是合法的 HTTPS 公网地址') from None


def _resolve(host, port):
    # 系统解析器可能长时间阻塞；限制等待及挂起解析线程总数。
    if not _DNS_SLOTS.acquire(timeout=1):
        raise UpstreamError(503, 'AI 服务地址解析繁忙', retryable=True)
    result = queue.Queue(maxsize=1)
    def resolve():
        try:
            result.put(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except (OSError, UnicodeError):
            result.put(None)
        finally:
            _DNS_SLOTS.release()
    worker = threading.Thread(target=resolve, daemon=True)
    try:
        worker.start()
    except RuntimeError:
        _DNS_SLOTS.release()
        raise UpstreamError(503, 'AI 服务地址解析繁忙', retryable=True) from None
    try:
        records = result.get(timeout=8)
    except queue.Empty:
        raise UpstreamError(503, 'AI 服务地址解析超时', retryable=True) from None
    if not records:
        raise UpstreamError(503, 'AI 服务地址解析失败', retryable=True)
    for family, _, _, _, addr in records:
        try:
            ip = ipaddress.ip_address(addr[0])
            if isinstance(ip, ipaddress.IPv6Address):
                if ip.ipv4_mapped:
                    ip = ip.ipv4_mapped
                elif ip.sixtofour or ip.teredo or ip in ipaddress.ip_network('64:ff9b::/96') or ip in ipaddress.ip_network('64:ff9b:1::/48'):
                    raise ValueError
            if not ip.is_global or ip.is_multicast or ip.is_reserved:
                raise ValueError
        except ValueError:
            raise UpstreamError(400, 'AI 服务地址不能指向局域网或保留地址') from None
    return records


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, port, records, timeout):
        super().__init__(host, port=port, timeout=timeout, context=ssl.create_default_context())
        self.records = records

    def connect(self):
        deadline = time.monotonic() + self.timeout
        for family, kind, proto, _, addr in self.records:
            sock = socket.socket(family, kind, proto)
            try:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise OSError('connect deadline')
                sock.settimeout(remaining)
                sock.connect(addr)  # 连接解析并检验过的数字地址，TLS 仍验证原始域名
                self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
                return
            except OSError:
                sock.close()
        raise OSError('connect failed')


def request(url, *, method='POST', headers=None, body=None, timeout=90,
            response_limit=MAX_RESPONSE):
    u = endpoint(url)
    if body is not None and len(body) > MAX_PAYLOAD:
        raise UpstreamError(413, 'AI 请求内容超过大小限制')
    conn = _PinnedHTTPS(u.hostname, u.port or 443, _resolve(u.hostname, u.port or 443), timeout)
    timer = None
    try:
        started = time.monotonic()
        try:
            conn.connect()
        except OSError:
            raise UpstreamError(503, 'AI 服务连接失败', retryable=True) from None
        connected_socket = conn.sock
        def abort():
            try:
                connected_socket.shutdown(socket.SHUT_RDWR)
            except (OSError, AttributeError):
                pass
        timer = threading.Timer(max(0.01, timeout - (time.monotonic() - started)), abort)
        timer.daemon = True
        timer.start()
        try:
            path = u.path or '/'
            if u.query:
                path += '?' + u.query
            conn.request(method, path, body=body, headers=headers or {})
            res = conn.getresponse()
            status = res.status
            if not 200 <= status < 300:
                # 不读取或转发错误正文（可能包含密钥、提示词或用户隐私）
                if status == 429 or status == 402:
                    delay = res.getheader('Retry-After', '')
                    seconds = min(86400, max(60, int(delay))) if delay.isdecimal() and len(delay) < 7 else 300
                    raise UpstreamError(429, 'AI 服务额度或频率受限', retryable=True, cooldown=seconds)
                if status == 503:
                    # 503 不一定保证请求未计费，保守终止。
                    raise UpstreamError(503, 'AI 服务暂时不可用')
                if status in (401, 403):
                    raise UpstreamError(502, 'AI 服务认证或权限失败')
                if 300 <= status < 400:
                    raise UpstreamError(502, 'AI 服务重定向已被拒绝')
                raise UpstreamError(502, 'AI 服务请求失败')
            length = res.getheader('Content-Length', '')
            if length.isdecimal() and (len(length) > 9 or int(length) > response_limit):
                raise UpstreamError(502, 'AI 服务响应过大')
            data = res.read(response_limit + 1)
            if len(data) > response_limit:
                raise UpstreamError(502, 'AI 服务响应过大')
            return data, res.getheader('Content-Type', '')
        except (OSError, http.client.HTTPException, ValueError):
            # 请求可能已被上游执行；禁止重试造成额外费用或重复操作。
            raise UpstreamError(502, 'AI 请求结果不确定，请稍后检查') from None
    finally:
        if timer is not None:
            timer.cancel()
        conn.close()


def json_request(url, headers, payload=None, *, timeout=90):
    hdr = dict(headers)
    hdr['Accept'] = 'application/json'
    body = None
    if payload is not None:
        hdr['Content-Type'] = 'application/json'
        body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    data, _ = request(url, method='POST' if payload is not None else 'GET', headers=hdr, body=body, timeout=timeout)
    return parse_json(data)


def parse_json(data):
    try:
        result = json.loads(data)
        if not isinstance(result, dict):
            raise ValueError
        return result
    except (ValueError, UnicodeError):
        raise UpstreamError(502, 'AI 服务返回的数据格式无效') from None

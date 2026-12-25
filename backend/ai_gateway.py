"""Member AI request routing, quota accounting and safe provider failover."""
import json
import time

from fastapi import HTTPException

from . import ai_adapters as adapters
from . import member_ai
from .ai_transport import UpstreamError


def _features(messages, tools):
    required = ['text']
    if tools:
        required.append('tools')
    for message in messages:
        if isinstance(message.get('content'), list) and any(
            part.get('type') == 'image_url' for part in message['content']):
            required.append('vision')
            break
    return tuple(required)


def _estimate(messages, tools=None):
    # UTF-8 byte count bounds ordinary text tokens conservatively. Base64 is
    # transported as an image and is not itself tokenized as text.
    total = 32
    for message in messages:
        clean = {k:v for k,v in message.items() if not k.startswith('_')}
        if isinstance(clean.get('content'), list):
            parts = []
            for part in clean['content']:
                if part.get('type') == 'image_url':
                    total += 16384
                else:
                    parts.append(part)
            clean['content'] = parts
        total += len(json.dumps(clean, ensure_ascii=False).encode('utf-8')) + 16
        cached = message.get('_provider_message')
        if isinstance(cached, dict):
            total += len(str(cached.get('reasoning_content','')).encode('utf-8'))
    if tools:
        total += len(json.dumps(tools, ensure_ascii=False).encode('utf-8'))
    return total


def _pinned(messages):
    # Only an active tool round is pinned; old conversation history is not.
    if not messages or messages[-1].get('role') != 'tool':
        return None
    for message in reversed(messages):
        if message.get('role') == 'tool':
            continue
        if message.get('role') == 'assistant' and message.get('tool_calls'):
            if message.get('_provider_id') and message.get('_model'):
                return message['_provider_id'], message['_model']
        break
    return None


def _limit(c, key, default):
    try:
        return max(1, int(c.get(key, c.get({'maxOutput':'max_output','maxContext':'max_context'}[key], default))))
    except (TypeError, ValueError):
        return default


def _handle(owner, feature, *, system, required, attempt, estimate, image=False, reference=False,
            pinned=None, operation_id=None):
    if system and feature != 'feedback':
        raise HTTPException(403, '仅反馈分析可使用系统 AI 配额')
    options = member_ai.candidates(owner, feature, required=required, system=system)
    last = None
    supported = False
    for c in options:
        pid, mid = adapters.provider(c), adapters.model(c)
        if pinned and (pid,mid) != pinned:
            continue
        if image and not adapters.supports_image(c,reference):
            continue
        supported = True
        try:
            tokens, output = estimate(c)
            lease = member_ai.reserve(owner, feature, pid, mid,
                    estimated_tokens=tokens, estimated_images=1 if image else 0,
                    system=system, operation_id=operation_id)
        except HTTPException as exc:
            if exc.status_code == 429 and (exc.headers or {}).get('X-AI-Limit') == 'provider' and not pinned:
                last = exc
                continue
            raise
        except UpstreamError as exc:
            last = HTTPException(exc.code,str(exc))
            if pinned:
                raise last from None
            continue
        try:
            result = attempt(c,output)
        except UpstreamError as exc:
            member_ai.settle(lease,success=False,error=f'upstream_{exc.code}',cooldown_seconds=exc.cooldown,
                             input_tokens=0 if exc.retryable else None,
                             output_tokens=0 if exc.retryable else None,
                             images=0 if exc.retryable or not image else None)
            last = HTTPException(exc.code,str(exc))
            if exc.retryable and not pinned:
                continue
            raise last from None
        except Exception:
            member_ai.settle(lease,success=False,error='upstream_uncertain',images=None if image else 0)
            raise HTTPException(502,'AI 请求结果不确定，请稍后检查') from None
        usage = result.get('usage') or {}
        member_ai.settle(lease,success=True,input_tokens=usage.get('input_tokens'),
                         output_tokens=usage.get('output_tokens'),images=1 if image else 0)
        return result
    if last:
        raise last
    if pinned:
        raise HTTPException(503,'当前工具调用的 AI 模型不可用，不能切换模型续写')
    if not supported:
        raise HTTPException(503,'管理员尚未配置支持此类生图的模型' if image else '管理员尚未配置支持该功能的文本模型')
    raise HTTPException(503,'AI 服务暂时不可用')


def complete(owner_id, feature, messages, *, system=False, tools=None, max_output=2048,
             operation_id=None):
    if feature not in ('chat','review','feedback') or not isinstance(messages,list) or not messages:
        raise HTTPException(400,'AI 请求格式无效')
    if any(not isinstance(m,dict) for m in messages):
        raise HTTPException(400,'AI 消息格式无效')
    try:
        requested = max(1,min(int(max_output),65536))
        input_tokens = _estimate(messages,tools)
        required = _features(messages,tools)
    except (ValueError,TypeError,AttributeError):
        raise HTTPException(400,'AI 请求格式无效') from None
    def estimate(c):
        output = min(requested,_limit(c,'maxOutput',4096))
        if input_tokens + output > _limit(c,'maxContext',131072):
            raise UpstreamError(413,'AI 请求超过模型上下文限制')
        return input_tokens + output,output
    return _handle(owner_id,feature,system=system,required=required,
                   attempt=lambda c,out:adapters.complete(c,messages,tools,out),
                   estimate=estimate,pinned=_pinned(messages),operation_id=operation_id)


def generate_image(owner_id,prompt,reference=None,*,system=False,operation_id=None):
    if not isinstance(prompt,str) or not prompt.strip() or len(prompt)>16000:
        raise HTTPException(400,'AI 生图提示词格式无效')
    return _handle(owner_id,'image',system=system,required=('image',),
                   estimate=lambda c:(len(prompt.encode('utf-8'))+(16384 if reference else 0)+32,0),
                   attempt=lambda c,_:adapters.generate_image(c,prompt,reference),
                   image=True,reference=bool(reference),operation_id=operation_id)


def test_provider(candidate,feature='chat'):
    """Non-generative connectivity test only; never return provider credentials."""
    try:
        if adapters.gemini(candidate):
            adapters.json_request(adapters.gemini_route(candidate),adapters.headers(candidate))
        else:
            adapters.json_request(adapters.route(candidate,'models'),adapters.headers(candidate))
        return {'ok':True,'message':'服务地址与认证连接成功；具体模型能力需按配置及实际请求验证'}
    except UpstreamError as exc:
        return {'ok':False,'message':str(exc)}
    except Exception:
        return {'ok':False,'message':'AI 服务连接测试失败'}


def test_model(candidate, kind):
    """Explicit administrator capability probe of exactly one selected model.

    The route reserves and settles a provider-quota test lease separately.
    This function does not retry, fallback, touch catalog data or use user data.
    """
    if kind not in ('text','image'):
        raise HTTPException(400,'请选择文本或图片能力测试')
    if kind not in (candidate.get('capabilities') or []):
        raise HTTPException(400,'所选模型未配置对应能力')
    if kind == 'image' and not (adapters.supports_image(candidate) or adapters.supports_image(candidate,True)):
        raise HTTPException(400,'所选模型的生图协议尚未接入')
    start = time.monotonic()
    try:
        if kind == 'text':
            result = adapters.complete(candidate,
                [{'role':'user','content':'请只回复：连接测试成功。'}],None,
                min(64,_limit(candidate,'maxOutput',64)))
            content = result.get('content','')
            key = candidate.get('apiKey') or candidate.get('api_key')
            if isinstance(key,str) and key:
                content = content.replace(key,'[已隐藏]')
            if not content.strip():
                raise UpstreamError(502,'模型未返回文本')
            reply = {'kind':'text','content':content[:500]}
        else:
            result = adapters.generate_image(candidate,
                '生成一张简单的测试静态图：白色背景上的单个橙色实心圆，无文字，无其他元素。',
                probe=True)
            reply = {'kind':'image','bytes':result['bytes'],'mime':result['mime']}
        reply['usage'] = result.get('usage') or {}
        reply['elapsedMs'] = round((time.monotonic()-start)*1000)
        return reply
    except UpstreamError as exc:
        # Internal route uses these safe categorical headers to settle test lease.
        headers = {'X-AI-Not-Processed':'1'} if exc.retryable else {}
        if exc.cooldown:
            headers['X-AI-Cooldown-Seconds'] = str(exc.cooldown)
        raise HTTPException(exc.code,str(exc),headers=headers) from None
    except Exception:
        raise HTTPException(502,'模型能力测试结果不确定') from None

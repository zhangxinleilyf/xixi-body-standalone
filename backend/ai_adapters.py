"""Protocol adapters for public AI service APIs. No provider-specific data is persisted."""
import base64
import io
import json
import re
import uuid
from urllib.parse import quote

from PIL import Image

from .ai_transport import UpstreamError, endpoint, json_request, request, parse_json


def model(c):
    return c.get('model') or c.get('modelId') or c.get('model_id')


def provider(c):
    return c.get('id') or c.get('providerId') or c.get('provider_id')


def base(c):
    url = c.get('baseUrl') or c.get('base_url')
    endpoint(url, base=True)
    return url.rstrip('/')


def gemini(c):
    return str(c.get('vendor', '')).lower() in ('gemini', 'google') and not base(c).endswith('/openai')


def headers(c):
    key = c.get('apiKey') or c.get('api_key')
    if not isinstance(key, str) or not key or any(ord(ch) < 32 or ord(ch) > 126 for ch in key):
        raise UpstreamError(400, 'AI 服务密钥尚未配置或格式无效')
    return {'x-goog-api-key': key} if gemini(c) else {'Authorization': 'Bearer ' + key}


def route(c, suffix):
    return base(c) + '/' + suffix.lstrip('/')


def gemini_route(c, suffix=''):
    name = str(model(c))
    if name.startswith('models/'):
        name = name[7:]
    if not re.fullmatch(r'[a-zA-Z0-9._-]+', name):
        raise UpstreamError(400, 'Gemini 模型名称无效')
    return route(c, 'models/' + quote(name, safe='') + suffix)


def image_data(value):
    if isinstance(value, tuple) and len(value) == 2:
        data, mime = value
    elif isinstance(value, str):
        match = re.fullmatch(r'data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)', value)
        if not match:
            raise UpstreamError(400, '仅支持内嵌图片，不支持外部图片地址')
        mime, encoded = match.groups()
        if len(encoded) > 16 * 1024 * 1024:
            raise UpstreamError(413, 'AI 图片超过大小限制')
        try:
            data = base64.b64decode(encoded, validate=True)
        except ValueError:
            raise UpstreamError(400, '图片编码无效') from None
    else:
        raise UpstreamError(400, 'AI 图片格式无效')
    if not isinstance(data, bytes) or not data or len(data) > 12 * 1024 * 1024:
        raise UpstreamError(413, 'AI 图片超过大小限制')
    return data, mime


def verified_image(data, *, normalize=False):
    try:
        if not data or len(data) > 20 * 1024 * 1024:
            raise ValueError
        with Image.open(io.BytesIO(data)) as im:
            if im.width * im.height > 25_000_000 or im.format not in ('PNG', 'JPEG', 'WEBP', 'GIF'):
                raise ValueError
            mime = {'PNG':'image/png', 'JPEG':'image/jpeg', 'WEBP':'image/webp', 'GIF':'image/gif'}[im.format]
            im.load()
            if normalize and mime == 'image/gif':
                stream = io.BytesIO()
                im.convert('RGB').save(stream, format='PNG')
                return stream.getvalue(), 'image/png'
        return data, mime
    except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
        raise UpstreamError(502, 'AI 图片内容无效或超过尺寸限制') from None


def _usage(raw, native=False):
    def integer(value):
        return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None
    raw = raw if isinstance(raw, dict) else {}
    if native:
        out = integer(raw.get('candidatesTokenCount'))
        thoughts = integer(raw.get('thoughtsTokenCount'))
        return {'input_tokens':integer(raw.get('promptTokenCount')),
                'output_tokens':out + (thoughts or 0) if out is not None else thoughts}
    return {'input_tokens':integer(raw.get('prompt_tokens', raw.get('input_tokens'))),
            'output_tokens':integer(raw.get('completion_tokens', raw.get('output_tokens')))}


def _parts(content):
    if isinstance(content, str):
        return [{'text': content}]
    if content is None:
        return []
    if not isinstance(content, list):
        raise UpstreamError(400, 'AI 消息格式无效')
    parts = []
    for item in content:
        if item.get('type') == 'text':
            parts.append({'text': str(item.get('text', ''))})
        elif item.get('type') == 'image_url':
            raw = item.get('image_url')
            data, _ = image_data(raw.get('url') if isinstance(raw, dict) else raw)
            data, mime = verified_image(data, normalize=True)
            parts.append({'inlineData': {'mimeType': mime, 'data': base64.b64encode(data).decode('ascii')}})
        else:
            raise UpstreamError(400, 'AI 消息包含不支持的内容类型')
    return parts


def _compatible_messages(c, messages):
    result = []
    for msg in messages:
        clean = {k:msg[k] for k in ('role','content','tool_calls','tool_call_id','name') if k in msg}
        if clean.get('role') == 'assistant' and clean.get('tool_calls') and msg.get('_provider_id') == provider(c) and msg.get('_model') == model(c):
            cached = msg.get('_provider_message')
            if isinstance(cached, dict):
                # 仅回传本模型工具调用要求的推理上下文。
                if isinstance(cached.get('reasoning_content'), str):
                    clean['reasoning_content'] = cached['reasoning_content']
        if isinstance(clean.get('content'), list):
            parts = _parts(clean['content'])
            clean['content'] = [{'type':'text','text':p['text']} if 'text' in p else
                {'type':'image_url','image_url':{'url':'data:' + p['inlineData']['mimeType'] +
                     ';base64,' + p['inlineData']['data']}} for p in parts]
        result.append(clean)
    return result


def _native_payload(c, messages, tools, max_output):
    contents, system = [], []
    tool_names = {}
    for msg in messages:
        role = msg.get('role')
        if role in ('system', 'developer'):
            if not isinstance(msg.get('content'), str):
                raise UpstreamError(400, '系统提示词格式无效')
            system.append({'text': msg['content']})
            continue
        if role == 'tool':
            call_id = msg.get('tool_call_id')
            name = tool_names.get(call_id)
            if not name:
                raise UpstreamError(400, 'AI 工具响应缺少对应调用')
            try:
                response = json.loads(msg.get('content', ''))
                if not isinstance(response, dict):
                    response = {'result': response}
            except (ValueError, TypeError):
                response = {'result': msg.get('content')}
            fn = {'name': name, 'response': response}
            if not str(call_id).startswith('loopbody-'):
                fn['id'] = call_id
            item = {'functionResponse': fn}
            if contents and contents[-1]['role'] == 'user' and all('functionResponse' in p for p in contents[-1]['parts']):
                contents[-1]['parts'].append(item)
            else:
                contents.append({'role':'user','parts':[item]})
            continue
        parts = _parts(msg.get('content'))
        if role == 'assistant':
            calls = msg.get('tool_calls') or []
            if calls:
                for call in calls:
                    tool_names[call['id']] = call['function']['name']
                raw = msg.get('_provider_message')
                if msg.get('_provider_id') == provider(c) and msg.get('_model') == model(c) and isinstance(raw, dict) and raw.get('role') == 'model':
                    contents.append(raw)
                    continue
                for call in calls:
                    fn = call['function']
                    parts.append({'functionCall':{'name':fn['name'],'args':json.loads(fn.get('arguments','{}'))}})
            role = 'model'
        elif role != 'user':
            raise UpstreamError(400, 'AI 消息角色无效')
        if parts:
            contents.append({'role': role, 'parts': parts})
    payload = {'contents':contents,'generationConfig':{'maxOutputTokens':max_output}}
    if system:
        payload['systemInstruction'] = {'parts':system}
    if tools:
        payload['tools'] = [{'functionDeclarations':[
            {'name':t['function']['name'], 'description': t['function'].get('description',''),
             'parametersJsonSchema':t['function'].get('parameters', {'type':'object','properties':{}})}
            for t in tools]}]
    return payload


def _tool_call(name, args, ident=None):
    if not isinstance(name, str) or not name:
        raise UpstreamError(502, 'AI 工具调用格式无效')
    ident = ident or 'loopbody-' + uuid.uuid4().hex
    if not isinstance(args, str):
        args = json.dumps(args, ensure_ascii=False)
    return {'id':ident,'type':'function','function':{'name':name,'arguments':args}}


def complete(c, messages, tools, max_output):
    if gemini(c):
        raw = json_request(gemini_route(c, ':generateContent'), headers(c),
                           _native_payload(c,messages,tools,max_output))
        try:
            candidate = raw['candidates'][0]
            native = candidate['content']
            parts = native['parts']
            content = ''.join(p.get('text','') for p in parts if not p.get('thought'))
            calls = [_tool_call(p['functionCall']['name'], p['functionCall'].get('args',{}),
                               p['functionCall'].get('id')) for p in parts if 'functionCall' in p]
        except (KeyError, IndexError, TypeError, ValueError):
            raise UpstreamError(502, 'AI 服务未返回可用内容') from None
        usage = _usage(raw.get('usageMetadata'), True)
    else:
        payload = {'model':model(c), 'messages':_compatible_messages(c,messages)}
        vendor = str(c.get('vendor','')).lower()
        token_key = 'max_completion_tokens' if vendor == 'openai' else 'max_tokens'
        payload[token_key] = max_output
        if tools:
            payload['tools'] = tools
        raw = json_request(route(c,'chat/completions'), headers(c),payload)
        try:
            native = raw['choices'][0]['message']
            content = native.get('content') or ''
            if not isinstance(content, str):
                raise ValueError
            calls = [_tool_call(t['function']['name'],t['function'].get('arguments','{}'),t.get('id'))
                     for t in native.get('tool_calls') or []]
        except (KeyError, IndexError, TypeError, ValueError):
            raise UpstreamError(502, 'AI 服务未返回可用内容') from None
        usage = _usage(raw.get('usage'))
    if not content and not calls:
        raise UpstreamError(502,'AI 服务未返回可用内容')
    return {'content':content,'tool_calls':calls,'usage':usage,
            'assistant_message':{'role':'assistant','content':content or None,
                **({'tool_calls':calls} if calls else {}), '_provider_message':native,
                '_provider_id':provider(c),'_model':model(c)},
            'provider_id':provider(c),'model':model(c)}


def siliconflow(c):
    vendor = str(c.get('vendor','')).lower()
    return vendor == 'siliconflow' or (vendor == 'custom' and urlsplit(base(c)).hostname == 'api.siliconflow.cn')


def supports_image(c, reference=False):
    if siliconflow(c):
        name = str(model(c)).lower()
        edit_only = 'image-edit' in name
        if reference:
            return edit_only or 'kolors' in name or 'sensenova' in name
        return not edit_only
    vendor = str(c.get('vendor','')).lower()
    if gemini(c):
        return True
    if vendor in ('openai','custom'):
        return True
    if vendor in ('zhipu','doubao'):
        return not reference
    return False


def _multipart(fields, reference):
    boundary = 'loopbody-' + uuid.uuid4().hex
    data, mime = verified_image(image_data(reference)[0], normalize=True)
    suffix = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[mime]
    chunks = []
    for name, value in fields.items():
        chunks.append(('--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n'+str(value)+'\r\n').encode())
    chunks.extend([('--'+boundary+'\r\nContent-Disposition: form-data; name="image"; filename="reference.'+suffix+'"\r\nContent-Type: '+mime+'\r\n\r\n').encode(),
                   data,b'\r\n',('--'+boundary+'--\r\n').encode()])
    return b''.join(chunks), 'multipart/form-data; boundary='+boundary


def generate_image(c,prompt,reference=None,*,probe=False):
    if siliconflow(c):
        if probe and not reference and not supports_image(c) and supports_image(c,True):
            buf=io.BytesIO()
            Image.new('RGB',(256,256),'white').save(buf,format='PNG')
            reference=(buf.getvalue(),'image/png')
        if not supports_image(c,bool(reference)):
            raise UpstreamError(400,'当前硅基流动模型不支持此种生图方式')
        name=str(model(c))
        fields={'model':name,'prompt':prompt,'image_size':'1328x1328' if name == 'Qwen/Qwen-Image' else '1024x1024'}
        if reference:
            raw_ref,mime=verified_image(image_data(reference)[0],normalize=True)
            fields['images']=[{'url':'data:'+mime+';base64,'+base64.b64encode(raw_ref).decode('ascii')}]
        raw=json_request(route(c,'images/generations'),headers(c),fields,timeout=180)
        try:
            result=(raw.get('images') or raw.get('data'))[0]
            if result.get('b64_json'):
                data=base64.b64decode(result['b64_json'],validate=True)
            elif result.get('url'):
                data,_=request(result['url'],method='GET',response_limit=20*1024*1024)
            else:
                raise ValueError
        except (KeyError,IndexError,TypeError,ValueError):
            raise UpstreamError(502,'AI 供应商未返回有效图片') from None
        usage=_usage(raw.get('usage'))
    elif gemini(c):
        parts = [{'text':prompt}]
        if reference:
            data,mime = verified_image(image_data(reference)[0], normalize=True)
            parts.append({'inlineData':{'mimeType':mime,'data':base64.b64encode(data).decode('ascii')}})
        raw = json_request(gemini_route(c,':generateContent'),headers(c),
            {'contents':[{'role':'user','parts':parts}],
             'generationConfig':{'responseModalities':['TEXT','IMAGE']}},timeout=180)
        try:
            selected = next(p['inlineData'] for p in raw['candidates'][0]['content']['parts']
                            if not p.get('thought') and 'inlineData' in p)
            encoded = selected['data']
            data = base64.b64decode(encoded, validate=True)
        except (KeyError, IndexError, TypeError, ValueError, StopIteration):
            raise UpstreamError(502,'AI 服务未返回有效图片') from None
        usage = _usage(raw.get('usageMetadata'),True)
    else:
        vendor = str(c.get('vendor','')).lower()
        name = model(c)
        fields = {'model':name,'prompt':prompt}
        if vendor in ('openai','custom'):
            fields['n'] = 1
            if str(name).startswith('gpt-image'):
                fields['output_format'] = 'png'
                if probe and vendor == 'openai':
                    fields.update({'quality':'low','size':'1024x1024'})
            else:
                fields['response_format'] = 'b64_json'
                if probe and vendor == 'openai' and name == 'dall-e-2':
                    fields['size'] = '256x256'
        elif vendor == 'doubao':
            fields['response_format'] = 'b64_json'
        if reference:
            body, content_type = _multipart(fields,reference)
            hdr = headers(c); hdr['Content-Type'] = content_type
            raw_bytes,_ = request(route(c,'images/edits'),headers=hdr,body=body,timeout=180)
            raw = parse_json(raw_bytes)
        else:
            raw = json_request(route(c,'images/generations'),headers(c),fields,timeout=180)
        try:
            result = raw['data'][0]
            if result.get('b64_json'):
                data = base64.b64decode(result['b64_json'],validate=True)
            elif result.get('url'):
                # 下载签名公网 URL，不传 API Key、Cookie，也不跟随跳转。
                data,_ = request(result['url'], method='GET', response_limit=20*1024*1024)
            else:
                raise ValueError
        except (KeyError,IndexError,TypeError,ValueError):
            raise UpstreamError(502,'AI 服务未返回有效图片') from None
        usage = _usage(raw.get('usage'))
    data,mime = verified_image(data)
    return {'bytes':data,'mime':mime,'usage':usage, 'provider_id':provider(c),'model':model(c)}

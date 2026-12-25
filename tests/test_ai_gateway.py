import base64
import io
import socket
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from PIL import Image

from backend import ai_gateway as gateway, ai_adapters as adapters, ai_transport as transport


def candidate(pid='first',vendor='openai', model='gpt-4o'):
    return {'id':pid,'vendor':vendor,'model':model,'baseUrl':'https://example.com/v1',
            'apiKey':'test-secret','capabilities':['text','tools','vision','image'],
            'maxOutput':4096,'maxContext':131072}


def png():
    output=io.BytesIO()
    Image.new('RGB',(8,8),'red').save(output,format='PNG')
    return output.getvalue()


class GatewayTest(unittest.TestCase):
    def setUp(self):
        for name in ('candidates','reserve','settle'):
            p=patch.object(gateway.member_ai,name)
            setattr(self,name,p.start())
            self.addCleanup(p.stop)
        self.candidates.return_value=[candidate(),candidate('second')]
        self.reserve.side_effect=['lease1','lease2']

    def test_quota_fallback_and_actual_usage(self):
        with patch.object(adapters,'complete',side_effect=[
            transport.UpstreamError(429,'quota',retryable=True,cooldown=120),
            {'content':'完成','usage':{'input_tokens':100,'output_tokens':20}}]):
            self.assertEqual(gateway.complete('owner','chat',[{'role':'user','content':'你好'}])['content'],'完成')
        self.assertEqual(self.reserve.call_count,2)
        self.assertEqual(self.settle.call_args_list[0].kwargs['cooldown_seconds'],120)
        self.assertEqual(self.settle.call_args_list[1].kwargs['input_tokens'],100)

    def test_uncertain_no_retry(self):
        with patch.object(adapters,'complete',side_effect=transport.UpstreamError(502,'unknown')):
            with self.assertRaises(HTTPException):
                gateway.complete('owner','chat',[{'role':'user','content':'hello'}])
        self.assertEqual(self.reserve.call_count,1)
        self.assertFalse(self.settle.call_args.kwargs['success'])

    def test_account_limit_no_retry(self):
        self.reserve.side_effect=HTTPException(429,'limit',headers={'X-AI-Limit':'account'})
        with self.assertRaises(HTTPException):
            gateway.complete('owner','chat',[{'role':'user','content':'hello'}])
        self.assertEqual(self.reserve.call_count,1)
        self.settle.assert_not_called()

    def test_tool_round_pins_provider(self):
        calls=[{'id':'call1','type':'function','function':{'name':'list_logs','arguments':'{}'}}]
        messages=[{'role':'user','content':'hello'},
                  {'role':'assistant','content':None,'tool_calls':calls,'_provider_id':'second','_model':'gpt-4o'},
                  {'role':'tool','tool_call_id':'call1','content':'{}'}]
        with patch.object(adapters,'complete',return_value={'content':'ok','usage':{}}):
            gateway.complete('owner','chat',messages)
        self.assertEqual(self.reserve.call_args.args[2],'second')

    def test_feedback_system_only(self):
        with patch.object(adapters,'complete',return_value={'content':'ok','usage':{}}):
            gateway.complete('owner','feedback',[{'role':'user','content':'issue'}],system=True)
        self.assertTrue(self.reserve.call_args.kwargs['system'])
        with self.assertRaises(HTTPException):
            gateway.complete('owner','chat',[{'role':'user','content':'issue'}],system=True)

    def test_image_skips_unsupported(self):
        self.candidates.return_value=[candidate(vendor='deepseek'),candidate('second')]
        with patch.object(adapters,'generate_image',return_value={'bytes':png(),'mime':'image/png','usage':{}}):
            gateway.generate_image('owner','图')
        self.assertEqual(self.reserve.call_args.args[2],'second')
        self.assertEqual(self.settle.call_args.kwargs['images'],1)


class AdapterTest(unittest.TestCase):
    def test_siliconflow_image_protocols(self):
        text=candidate(vendor='siliconflow',model='Qwen/Qwen-Image')
        edit=candidate(vendor='siliconflow',model='Qwen/Qwen-Image-Edit-2509')
        self.assertTrue(adapters.supports_image(text))
        self.assertFalse(adapters.supports_image(text,True))
        self.assertFalse(adapters.supports_image(edit))
        self.assertTrue(adapters.supports_image(edit,True))
        result={'images':[{'url':'https://example.com/image.png'}]}
        with patch.object(adapters,'json_request',return_value=result) as upstream, patch.object(adapters,'request',return_value=(png(),{})) as download:
            r=adapters.generate_image(text,'one image')
            self.assertEqual(r['bytes'],png())
            self.assertEqual(upstream.call_args.args[0],'https://example.com/v1/images/generations')
            self.assertNotIn('response_format',upstream.call_args.args[2])
            self.assertNotIn('images',upstream.call_args.args[2])
            self.assertNotIn('headers',download.call_args.kwargs)
            r=adapters.generate_image(edit,'change this',(png(),'image/png'))
            body=upstream.call_args.args[2]
            self.assertTrue(body['images'][0]['url'].startswith('data:image/png;base64,'))
            self.assertEqual(r['usage'],{'input_tokens':None,'output_tokens':None})

    def test_openai_tool_round(self):
        c=candidate()
        reply={'choices':[{'message':{'role':'assistant','content':None,
               'reasoning_content':'private','tool_calls':[{'id':'1','function':{'name':'logs','arguments':'{}'}}]}}],
               'usage':{'prompt_tokens':10,'completion_tokens':4}}
        with patch.object(adapters,'json_request',return_value=reply) as upstream:
            result=adapters.complete(c,[{'role':'user','content':'hello'}],[],100)
            self.assertEqual(result['tool_calls'][0]['function']['name'],'logs')
            self.assertEqual(result['usage']['output_tokens'],4)
            msgs=[{'role':'user','content':'hello'},result['assistant_message'],
                  {'role':'tool','tool_call_id':'1','content':'[]'}]
            adapters.complete(c,msgs,[],100)
            self.assertEqual(upstream.call_args.args[2]['messages'][1]['reasoning_content'],'private')
            self.assertNotIn('_provider_message',upstream.call_args.args[2]['messages'][1])

    def test_gemini_signature_and_tool_results(self):
        c=candidate(vendor='gemini',model='gemini-3-flash')
        reply={'candidates':[{'content':{'role':'model','parts':[
            {'functionCall':{'name':'logs','args':{},'id':'call-g'},'thoughtSignature':'signature'}]}}],
            'usageMetadata':{'promptTokenCount':100,'candidatesTokenCount':5,'thoughtsTokenCount':20}}
        with patch.object(adapters,'json_request',return_value=reply) as upstream:
            result=adapters.complete(c,[{'role':'user','content':'hello'}],None,100)
            self.assertEqual(result['usage']['output_tokens'],25)
            adapters.complete(c,[{'role':'user','content':'hello'},result['assistant_message'],
                                   {'role':'tool','tool_call_id':'call-g','content':'{"a":1}'}],None,100)
            payload=upstream.call_args.args[2]
            self.assertEqual(payload['contents'][1]['parts'][0]['thoughtSignature'],'signature')
            self.assertEqual(payload['contents'][2]['parts'][0]['functionResponse']['response'],{'a':1})

    def test_image_b64(self):
        with patch.object(adapters,'json_request',return_value={'data':[{'b64_json':base64.b64encode(png()).decode()}]}) as req:
            result=adapters.generate_image(candidate(model='gpt-image-1'),'image')
        self.assertEqual(result['mime'],'image/png')
        self.assertTrue(req.call_args.args[0].endswith('/images/generations'))

    def test_remote_input_image_rejected(self):
        with self.assertRaises(transport.UpstreamError):
            adapters._parts([{'type':'image_url','image_url':{'url':'https://test.com/a.png'}}])


class TransportTest(unittest.TestCase):
    def test_deny_mixed_dns(self):
        records=[(socket.AF_INET,socket.SOCK_STREAM,0,'',('8.8.8.8',443)),
                 (socket.AF_INET,socket.SOCK_STREAM,0,'',('127.0.0.1',443))]
        with patch.object(transport.socket,'getaddrinfo',return_value=records):
            with self.assertRaises(transport.UpstreamError):
                transport._resolve('example.com',443)

    def test_deny_insecure_endpoints(self):
        for url in ('http://example.com','https://a:b@example.com','https://example.com#frag','https://example.com\\x'):
            with self.subTest(url=url),self.assertRaises(transport.UpstreamError):
                transport.endpoint(url)


class CapabilityProbeTest(unittest.TestCase):
    def test_text_is_small_and_redacts_secret(self):
        c=candidate()
        with patch.object(adapters,'complete',return_value={'content':'OK test-secret','usage':{'input_tokens':20,'output_tokens':2}}) as upstream:
            result=gateway.test_model(c,'text')
        self.assertEqual(result['content'],'OK [已隐藏]')
        self.assertEqual(upstream.call_args.args[-1],64)
        self.assertEqual(result['usage']['output_tokens'],2)

    def test_image_probe_one_low_quality(self):
        c=candidate(model='gpt-image-1')
        with patch.object(adapters,'json_request',return_value={'data':[{'b64_json':base64.b64encode(png()).decode()}]}) as upstream:
            result=gateway.test_model(c,'image')
        self.assertEqual(result['mime'],'image/png')
        fields=upstream.call_args.args[2]
        self.assertEqual(fields['n'],1)
        self.assertEqual(fields['quality'],'low')
        self.assertEqual(fields['size'],'1024x1024')

    def test_selected_capability_validation(self):
        c=candidate()
        c['capabilities']=['text']
        with patch.object(adapters,'generate_image') as adapter:
            with self.assertRaises(HTTPException) as error:
                gateway.test_model(c,'image')
            self.assertEqual(error.exception.status_code,400)
            adapter.assert_not_called()

    def test_probe_does_not_fallback_and_reports_cooldown(self):
        with patch.object(adapters,'complete',side_effect=transport.UpstreamError(429,'quota',retryable=True,cooldown=120)) as upstream:
            with self.assertRaises(HTTPException) as error:
                gateway.test_model(candidate(),'text')
        self.assertEqual(upstream.call_count,1)
        self.assertEqual(error.exception.headers['X-AI-Cooldown-Seconds'],'120')
        self.assertEqual(error.exception.headers['X-AI-Not-Processed'],'1')
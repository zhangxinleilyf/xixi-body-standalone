import pnvs from '@alicloud/dypnsapi20170525';
import openapi from '@alicloud/openapi-core';
import { HttpError } from './http.js';
import { phoneCodeLifetime } from './phone-auth.js';

export function createPhoneSms(env = process.env) {
  const accessKeyId = env.BODY_SMS_ACCESS_KEY_ID?.trim();
  const accessKeySecret = env.BODY_SMS_ACCESS_KEY_SECRET?.trim();
  const signName = env.BODY_SMS_SIGN_NAME?.trim();
  const templateCode = env.BODY_SMS_TEMPLATE_CODE?.trim();
  const schemeName = env.BODY_SMS_SCHEME_NAME?.trim() || undefined;
  const required = [accessKeyId, accessKeySecret, signName, templateCode];
  if (!required.some(Boolean) && !schemeName) return null;
  if (!required.every(Boolean)) {
    throw new Error('短信认证配置不完整，请同时设置 BODY_SMS_ACCESS_KEY_ID、BODY_SMS_ACCESS_KEY_SECRET、BODY_SMS_SIGN_NAME 和 BODY_SMS_TEMPLATE_CODE');
  }

  const client = new pnvs.default(new openapi.$OpenApiUtil.Config({
    accessKeyId, accessKeySecret, endpoint: 'dypnsapi.aliyuncs.com',
    connectTimeout: 3000, readTimeout: 5000
  }));
  const destination = (phone, outId) => ({ countryCode: '86', phoneNumber: phone.slice(3), schemeName, outId });
  const unavailable = () => new HttpError(502, '短信认证服务暂不可用，请稍后重试');
  function providerFailure(operation, result) {
    const code = typeof result?.code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(result.code)
      ? result.code : 'UNKNOWN';
    console.warn('PNVS %s failed (%s)', operation, code);
    return unavailable();
  }

  return {
    async send(phone, challengeId) {
      const request = new pnvs.SendSmsVerifyCodeRequest({
        ...destination(phone, challengeId), signName, templateCode,
        templateParam: JSON.stringify({ code: '##code##', min: String(phoneCodeLifetime / 60) }),
        validTime: phoneCodeLifetime, codeLength: 6, codeType: 1,
        duplicatePolicy: 1, returnVerifyCode: false
      });
      const { body } = await client.sendSmsVerifyCode(request).catch(error => { throw providerFailure('send', error); });
      if (body?.code !== 'OK' || !body.success) throw providerFailure('send', body);
    },
    async verify(phone, challengeId, code) {
      const request = new pnvs.CheckSmsVerifyCodeRequest({
        ...destination(phone, challengeId), verifyCode: code
      });
      const { body } = await client.checkSmsVerifyCode(request).catch(error => { throw providerFailure('verify', error); });
      if (body?.code !== 'OK' || !body.success) throw providerFailure('verify', body);
      return body.model?.verifyResult === 'PASS' && body.model?.outId === challengeId;
    }
  };
}

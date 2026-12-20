import { registerHooks } from 'node:module';
import './captcha-code.js';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('/lib/phone-sms.js')) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function createPhoneSms() {
          const sent = new Map();
          return {
            async send(phone, id) { sent.set(phone, id); },
            async verify(phone, id, code) { return sent.get(phone) === id && code === '012345'; }
          };
        }`
      };
    }
    return next(url, context);
  }
});

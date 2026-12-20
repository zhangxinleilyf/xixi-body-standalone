import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

export const captchaAnswer = '0856';

// Only preloaded by the isolated test server. Keep its real challenge lifecycle.
if (!process.env.NODE_TEST_CONTEXT) throw new Error('Test fixture only');
const { randomInt } = crypto;
crypto.randomInt = (...args) => args.length === 1 && args[0] === 10000
  ? Number(captchaAnswer)
  : randomInt(...args);
syncBuiltinESMExports();

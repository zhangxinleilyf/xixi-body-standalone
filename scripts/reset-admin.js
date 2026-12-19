import { open, close } from '../lib/db.js';
import { resetAdmin } from '../lib/accounts.js';

if (process.argv[2] !== '--from-env') throw Error('Usage: node scripts/reset-admin.js --from-env');
try {
  await resetAdmin(open(), process.env.BODY_PASSWORD);
  console.log('主管理员登录密码已重置为当前容器的 BODY_PASSWORD，旧会话已注销。');
} finally {
  close();
}

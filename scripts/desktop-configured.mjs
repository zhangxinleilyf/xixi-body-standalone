import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function localSite() {
  if (process.env.LOOPBODY_DESKTOP_SITE?.trim()) return process.env.LOOPBODY_DESKTOP_SITE.trim();
  try {
    const text = readFileSync(new URL('../.env', import.meta.url), 'utf8');
    const line = text.split(/\r?\n/).find(line => /^\s*(?:export\s+)?LOOPBODY_DESKTOP_SITE\s*=/.test(line));
    return line?.split('=').slice(1).join('=').trim().replace(/^(['"])(.*)\1$/, '$2') || '';
  } catch { return ''; }
}
const raw = localSite();
let site;
try {
  const url = new URL(raw);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) ||
      url.username || url.password || url.search || url.hash) throw new Error();
  site = url.origin + url.pathname.replace(/\/+$/, '');
} catch {
  console.error('请在 .env 或环境变量中设置有效的 LOOPBODY_DESKTOP_SITE（本机 HTTP 或 HTTPS NAS 地址）。');
  process.exit(1);
}
const mode = process.argv[2];
const script = mode === 'dev' ? 'node_modules/electron/cli.js' : 'node_modules/electron-builder/out/cli/cli.js';
if (!['dev','build','build-mac'].includes(mode)) process.exit(2);
const args = mode === 'dev' ? ['.'] : [...(mode === 'build-mac' ? ['--mac','dmg','--arm64','--publish','never'] : ['--win','nsis','--x64']),
  '--config.extraMetadata.loopBodyDefaultSite=' + site,
  '--config.appId=com.loopbody.desktop.configured',
  '--config.productName=LoopBody Desktop Configured',
  '--config.directories.output=' + (mode === 'build-mac' ? (process.env.LOOPBODY_DESKTOP_OUTPUT || 'dist/desktop-configured-mac') : 'dist/desktop-configured')];
if (mode === 'build-mac' && process.env.LOOPBODY_ELECTRON_DIST) args.push('--config.electronDist=' + process.env.LOOPBODY_ELECTRON_DIST);
const result = spawnSync(process.execPath,[script,...args],{
  cwd: root, stdio: 'inherit', env: {...process.env, LOOPBODY_DESKTOP_SITE: site}
});
process.exit(result.status ?? 1);

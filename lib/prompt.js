import { readFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyDir } from './db.js';

const SOURCE = fileURLToPath(new URL('../prompt.md', import.meta.url));
const TARGET = () => join(bodyDir(), 'prompt.md');

/** 提示词模板单独存一份：~/.dsh/xixi-body/prompt.md，首次运行时从插件复制。 */
export function loadPrompt() {
  try {
    const target = TARGET();
    if (!existsSync(target)) {
      mkdirSync(bodyDir(), { recursive: true });
      copyFileSync(SOURCE, target);
    }
    return readFileSync(target, 'utf8');
  } catch {
    try { return readFileSync(SOURCE, 'utf8'); } catch { return ''; }
  }
}

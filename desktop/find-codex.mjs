import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export async function listCodexCandidates(previous) {
  const windows = process.platform === 'win32';
  const executable = windows ? 'codex.exe' : 'codex';
  const directories = (process.env.PATH ?? '').split(delimiter)
    .map(directory => directory.replace(/^"(.*)"$/, '$1'))
    .filter(directory => isAbsolute(directory));
  const candidates = [previous, ...directories.map(directory => join(directory, executable))];
  const officialDesktop = [];

  if (windows) {
    // Desktop updates install a standalone CLI in a versioned local cache.
    // Prefer the newest official installed runtime over stale npm or cached paths.
    if (process.env.LOCALAPPDATA) {
      const root = join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
      for (const entry of await readdir(root).catch(() => [])) {
        const path = join(root, entry, executable);
        const info = await stat(path).catch(() => null);
        if (info?.isFile()) officialDesktop.push({ path, modified: info.mtimeMs });
      }
      officialDesktop.sort((a, b) => b.modified - a.modified);
    }
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const target = arch === 'arm64' ? 'aarch64' : 'x86_64';
    const roots = [join(homedir(), '.vscode', 'extensions'), join(homedir(), '.vscode-insiders', 'extensions')];
    if (process.env.APPDATA) directories.push(join(process.env.APPDATA, 'npm'));
    for (const directory of directories) {
      const modules = join(directory, 'node_modules', '@openai');
      const platformPackage = 'codex-win32-' + arch;
      for (const root of [modules, join(modules, 'codex', 'node_modules', '@openai')]) {
        candidates.push(join(root, platformPackage, 'vendor', target + '-pc-windows-msvc', 'codex', executable));
      }
    }
    for (const root of roots) {
      const extensions = await readdir(root).catch(() => []);
      extensions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const extension of extensions.filter(name => name.startsWith('openai.chatgpt-'))) {
        candidates.push(join(root, extension, 'bin', 'windows-' + target, executable));
      }
    }
  }

  const found = [];
  const seen = new Set();
  for (const path of [...officialDesktop.map(entry => entry.path), ...candidates]) {
    if (!path || !isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) continue;
    const key = windows ? path.toLowerCase() : path;
    if (seen.has(key)) continue;
    seen.add(key);
    const normalized = key.replaceAll('\\', '/').toLowerCase();
    const source = normalized.includes('/openai/codex/bin/') ? 'Codex 桌面版'
      : normalized.includes('/.vscode') ? 'VS Code 扩展'
      : normalized.includes('/node_modules/') ? 'npm CLI' : '系统 CLI';
    found.push({ path, source });
  }
  return found;
}

export async function findCodex(previous) {
  return (await listCodexCandidates(previous))[0]?.path ?? null;
}

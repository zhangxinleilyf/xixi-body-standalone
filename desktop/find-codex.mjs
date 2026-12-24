import { readdir, stat, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export async function* iterateCodexCandidates(previous, signal) {
  const windows = process.platform === 'win32';
  const executable = windows ? 'codex.exe' : 'codex';
  const directories = (process.env.PATH ?? '').split(delimiter)
    .map(directory => directory.replace(/^"(.*)"$/, '$1'))
    .filter(directory => isAbsolute(directory));
  const candidates = [previous, ...directories.map(directory => join(directory, executable))];
  const officialDesktop = [];
  const seen = new Set();
  async function* inspect(paths) {
    for (const path of paths) {
      if (signal?.aborted) return;
      if (!path || !isAbsolute(path)) continue;
      const key = windows ? path.toLowerCase() : path;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!(await stat(path).catch(() => null))?.isFile() || signal?.aborted) continue;
      if (!windows) { try { await access(path, 1); } catch { continue; } }
      if (signal?.aborted) return;
      const normalized = key.replaceAll('\\', '/').toLowerCase();
      const source = (normalized.includes('/openai/codex/bin/') || normalized.includes('.app/contents/resources/codex')) ? 'Codex 桌面版'
        : normalized.includes('/.vscode') ? 'VS Code 扩展'
        : normalized.includes('/node_modules/') ? 'npm CLI' : '系统 CLI';
      yield { path, source };
    }
  }

  if (windows) {
    // Desktop updates install a standalone CLI in a versioned local cache.
    // Prefer the newest official installed runtime over stale npm or cached paths.
    if (process.env.LOCALAPPDATA) {
      const root = join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
      for (const entry of await readdir(root).catch(() => [])) {
        if (signal?.aborted) return;
        const path = join(root, entry, executable);
        const info = await stat(path).catch(() => null);
        if (info?.isFile()) officialDesktop.push({ path, modified: info.mtimeMs });
      }
      officialDesktop.sort((a, b) => b.modified - a.modified);
    }
    yield* inspect(officialDesktop.map(entry => entry.path));
    yield* inspect(candidates.splice(0));
    if (signal?.aborted) return;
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
    yield* inspect(candidates.splice(0));
    if (signal?.aborted) return;
    for (const root of roots) {
      if (signal?.aborted) return;
      const extensions = await readdir(root).catch(() => []);
      extensions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const extension of extensions.filter(name => name.startsWith('openai.chatgpt-'))) {
        yield* inspect([join(root, extension, 'bin', 'windows-' + target, executable)]);
      }
    }
  }

  if (process.platform === 'darwin') {
    const home = homedir();
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const target = arch === 'arm64' ? 'aarch64' : 'x86_64';
    // Finder-launched apps normally lack a shell/nvm PATH. Probe only standard CLI locations.
    for (const apps of ['/Applications', join(home, 'Applications')]) {
      for (const app of ['ChatGPT.app','Codex.app']) {
        for (const tail of ['Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
          'Contents/Resources/codex-cli/bin/codex', 'Contents/Resources/codex']) {
          const path = join(apps,app,tail);
          yield* inspect([path]);
          if (signal?.aborted) return;
        }
      }
    }
    yield* inspect(candidates.splice(0));
    if (signal?.aborted) return;
    const roots = ['/opt/homebrew/bin','/usr/local/bin',join(home,'.local','bin')];
    const nvm = join(home,'.nvm','versions','node');
    const nodeVersions = (await readdir(nvm).catch(() => [])).sort((a,b) => b.localeCompare(a,'en',{numeric:true}));
    for (const version of nodeVersions) roots.push(join(nvm,version,'bin'));
    for (const root of [...directories,...roots]) {
      candidates.push(join(root,executable));
      const modules = join(root,'..','lib','node_modules','@openai');
      for (const base of [modules,join(modules,'codex','node_modules','@openai')]) {
        candidates.push(join(base,'codex-darwin-'+arch,'vendor',target+'-apple-darwin','codex','codex'),
          join(base,'codex-darwin-'+arch,'vendor',target+'-apple-darwin','codex'));
      }
    }
    yield* inspect(candidates.splice(0));
    if (signal?.aborted) return;
    for (const root of [join(home,'.vscode','extensions'),join(home,'.vscode-insiders','extensions')]) {
      if (signal?.aborted) return;
      const extensions = (await readdir(root).catch(() => [])).sort((a,b) => b.localeCompare(a,'en',{numeric:true}));
      for (const extension of extensions.filter(name => name.startsWith('openai.chatgpt-'))) {
        yield* inspect([join(root,extension,'bin','macos-'+target,executable)]);
      }
    }
  }

  yield* inspect(candidates);
}

export async function listCodexCandidates(previous) {
  const found = [];
  for await (const candidate of iterateCodexCandidates(previous)) found.push(candidate);
  return found;
}

export async function findCodex(previous) {
  for await (const candidate of iterateCodexCandidates(previous)) return candidate.path;
  return null;
}

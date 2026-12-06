import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';

const [root, output, consumerDir = process.cwd()] = process.argv.slice(2);
if (!root || !output) throw new Error('Usage: build-mcp-skills <skills-root> <output> [consumer-dir]');
// Consumer package owns the build dependency; optional explicit root for external cwd.
const { load, JSON_SCHEMA } = createRequire(resolve(consumerDir, 'package.json'))('js-yaml');
const mime = {
  '.md': 'text/markdown', '.json': 'application/json', '.yaml': 'application/yaml', '.yml': 'application/yaml',
  '.txt': 'text/plain', '.csv': 'text/csv', '.html': 'text/html', '.css': 'text/css',
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.py': 'text/x-python', '.sh': 'text/x-shellscript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.woff2': 'font/woff2',
};
function unsafeName(name) {
  return name.startsWith('.') || /^(?:credentials?|secrets?|id_rsa|id_ed25519)(?:\.|$)/i.test(name)
    || /\.(?:pem|key|p12|pfx|crt|cer|jks|keystore|pyc)$/i.test(name);
}
function* walk(dir) {
  const children = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const entry of children) {
    const path = join(dir, entry.name);
    if (unsafeName(entry.name)) throw new Error(`Unsafe skill entry: ${path}`);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile() && Object.hasOwn(mime, extname(path).toLowerCase())) yield path;
    else throw new Error(`Unsupported skill entry: ${path}`);
  }
}
function readBounded(path, remaining) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > remaining) throw new Error(`Skill exceeds size limits or is non-regular: ${path}`);
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== info.size) throw new Error(`Skill file changed during read: ${path}`);
    return buffer.subarray(0, offset);
  } finally { closeSync(fd); }
}
const entries = [], files = [];
for (const dir of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
  if (!dir.isDirectory() || unsafeName(dir.name) || dir.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dir.name)) throw new Error(`Invalid skill root: ${dir.name}`);
  const base = join(root, dir.name);
  const uri = `skill://${dir.name}/SKILL.md`;
  const resources = [];
  let size = 0;
  let frontmatter = null;
  for (const path of walk(base)) {
    if (resources.length >= 512) throw new Error(`Skill exceeds file count: ${base}`);
    const bytes = readBounded(path, 16 * 1024 * 1024 - size);
    const mimeType = mime[extname(path).toLowerCase()];
    const fileUri = `skill://${dir.name}/${relative(base, path).split(sep).map(encodeURIComponent).join('/')}`;
    const textual = mimeType.startsWith('text/') || ['application/json', 'application/yaml', 'image/svg+xml'].includes(mimeType);
    const text = textual ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) : null;
    if (fileUri === uri) {
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (!match || bytes.length > 4096) throw new Error(`Invalid or oversized skill: ${path}`);
      try {
        frontmatter = load(match[1], { schema: JSON_SCHEMA });
      } catch (error) {
        throw new Error(`Invalid skill frontmatter YAML: ${path}`, { cause: error });
      }
      if (frontmatter?.name !== dir.name || typeof frontmatter.description !== 'string' || !frontmatter.description.trim() || frontmatter.description.length > 1024) throw new Error(`Invalid skill frontmatter: ${path}`);
    }
    resources.push({ uri: fileUri, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, size: bytes.length });
    files.push({ uri: fileUri, mimeType, ...(text !== null ? { text } : { blob: bytes.toString('base64') }) });
    size += bytes.length;
  }
  if (!frontmatter || resources.length > 512 || size > 16 * 1024 * 1024) throw new Error(`Invalid skill manifest: ${base}`);
  entries.push({ uri, frontmatter, resources });
}
if (!entries.length) throw new Error(`No skills found under: ${root}`);
mkdirSync(dirname(output), { recursive: true });
const temp = `${output}.${randomUUID()}.tmp`;
try {
  writeFileSync(temp, `export const entries = ${JSON.stringify(entries)};\nexport const files = ${JSON.stringify(files)};\n`, { flag: 'wx' });
  renameSync(temp, output);
} finally { rmSync(temp, { force: true }); }
process.stdout.write(`MCP skills: ${entries.length}, files: ${files.length}, manifest bytes: ${Buffer.byteLength(JSON.stringify(entries))}\n`);

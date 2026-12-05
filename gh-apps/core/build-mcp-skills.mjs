import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';

const [root, output] = process.argv.slice(2);
if (!root || !output) throw new Error('Usage: build-mcp-skills <skills-root> <output>');
const mime = { '.md': 'text/markdown', '.json': 'application/json', '.yaml': 'application/yaml', '.yml': 'application/yaml', '.txt': 'text/plain' };
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.name.startsWith('.') || /^(?:credentials?|secrets?|id_rsa|id_ed25519)(?:\.|$)/i.test(entry.name)) throw new Error('Unsafe skill entry: ' + path);
    if (entry.isDirectory()) return walk(path);
    if (!entry.isFile() || !Object.hasOwn(mime, extname(path))) throw new Error('Unsupported skill entry: ' + path);
    return [path];
  });
}
const entries = [], files = [];
for (const dir of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
  if (!dir.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dir.name)) throw new Error('Invalid skill root: ' + dir.name);
  const base = join(root, dir.name);
  const uri = 'skill://' + dir.name + '/SKILL.md';
  const resources = [];
  let size = 0, frontmatter;
  for (const path of walk(base)) {
    const bytes = readFileSync(path);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const fileUri = 'skill://' + dir.name + '/' + relative(base, path).split(sep).map(encodeURIComponent).join('/');
    if (fileUri === uri) {
      // Restricted flat YAML profile; fail closed on richer frontmatter.
      const match = /^---\r?\nname: ([a-z0-9-]+)\r?\ndescription: ([A-Za-z0-9][^\r\n:#]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      if (!match || match[1] !== dir.name || bytes.length > 4096) throw new Error('Invalid or oversized skill frontmatter: ' + path);
      frontmatter = { name: match[1], description: match[2] };
    }
    resources.push({ uri: fileUri, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
    files.push({ uri: fileUri, mimeType: mime[extname(path)], text });
    size += bytes.length;
  }
  if (!frontmatter || resources.length > 512 || size > 16 * 1024 * 1024) throw new Error('Invalid skill manifest: ' + base);
  entries.push({ uri, frontmatter, resources });
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, 'export const entries = ' + JSON.stringify(entries) + ';\nexport const files = ' + JSON.stringify(files) + ';\n');
console.log('MCP skills: ' + entries.length + ', files: ' + files.length + ', manifest bytes: ' + Buffer.byteLength(JSON.stringify(entries)));

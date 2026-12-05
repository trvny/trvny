import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const builder = fileURLToPath(new URL('../../core/build-mcp-skills.mjs', import.meta.url));
test('builder preserves complete frontmatter and binary assets; rejects unsafe roots', () => {
  const temp = mkdtempSync(join(tmpdir(), 'skill-test-'));
  try {
    const root = join(temp, 'skills');
    const output = join(temp, 'manifest.ts');
    mkdirSync(root);
    const run = () => execFileSync(process.execPath, [builder, root, output], { stdio: 'pipe' });
    assert.throws(run);
    const skill = join(root, 'test');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: test\ndescription: "Test: full YAML"\nmetadata:\n  version: "1.0"\n---\n# Test\n');
    writeFileSync(join(skill, 'asset.png'), Buffer.from([0, 255, 1]));
    writeFileSync(join(skill, 'script.py'), 'print("ok")\n');
    run();
    const manifest = readFileSync(output, 'utf8');
    assert.match(manifest, /"metadata":\{"version":"1.0"\}/);
    assert.match(manifest, /"blob":"AP8B"/);
    assert.match(manifest, /skill:\/\/test\/script\.py/);
    const unsafe = join(root, 'secrets');
    mkdirSync(unsafe);
    assert.throws(run);
    rmSync(unsafe, { recursive: true });
    writeFileSync(join(skill, 'private.pem'), 'not a real key');
    assert.throws(run);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

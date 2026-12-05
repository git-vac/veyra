import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { RunReport } from '../src/evidence.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const working = fileURLToPath(new URL('../../examples/http-release/working.json', import.meta.url));
const candidate = fileURLToPath(new URL('../../examples/http-release/ack-without-write.json', import.meta.url));

async function scratchDirectory(t: TestContext) {
  const root = resolve(tmpdir());
  const scratch = await mkdtemp(join(root, 'veyra-output-'));
  assert.equal(dirname(resolve(scratch)), root);
  t.after(() => rm(scratch, { recursive: true, force: true }));
  return scratch;
}

async function sha256(path: string) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function invoke(...args: string[]) {
  const child = spawn(process.execPath, [cli, ...args], {
    stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' },
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [status] = await once(child, 'close');
  return { status, stderr };
}

test('replay preserves input evidence when the output names it directly or through a directory alias', async t => {
  const scratch = await scratchDirectory(t);
  const original = join(scratch, 'original');
  const alias = join(scratch, 'alias');
  await mkdir(original);
  await symlink(original, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const evidence = join(original, 'result.json');
  await copyFile(working, evidence);
  const hash = await sha256(evidence);
  for (const output of [original, alias]) {
    const run = await invoke('replay', evidence, '--out', output);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /Output file already exists at .*result\.json\. Choose a fresh directory with --out\./);
    assert.equal(await sha256(evidence), hash);
    assert.deepEqual(await readdir(original), ['result.json']);
  }
  assert.equal(JSON.parse(await readFile(evidence, 'utf8')).source, 'execution');
});

test('replay rolls back a second-file collision and can retry to a fresh destination', async t => {
  const scratch = await scratchDirectory(t);
  const html = join(scratch, 'report.html');
  await writeFile(html, 'previous report');
  const before = await sha256(html);
  const collision = await invoke('replay', working, '--out', scratch);
  assert.equal(collision.status, 2);
  assert.match(collision.stderr, /Output file already exists at .*report\.html/);
  assert.equal(await sha256(html), before);
  assert.deepEqual(await readdir(scratch), ['report.html']);

  const fresh = join(scratch, 'fresh');
  assert.deepEqual(await invoke('replay', working, '--out', fresh), { status: 0, stderr: '' });
  const result = join(fresh, 'result.json');
  const resultHash = await sha256(result);
  const htmlHash = await sha256(join(fresh, 'report.html'));
  assert.equal(JSON.parse(await readFile(result, 'utf8')).source, 'replay');
  assert.equal((await invoke('replay', candidate, '--out', fresh)).status, 2);
  assert.equal(await sha256(result), resultHash);
  assert.equal(await sha256(join(fresh, 'report.html')), htmlHash);
});

test('compare preserves existing Markdown and returns the regression code at a fresh destination', async t => {
  const scratch = await scratchDirectory(t);
  const markdown = join(scratch, 'comparison.md');
  await writeFile(markdown, 'previous comparison');
  const before = await sha256(markdown);
  const collision = await invoke('compare', working, candidate, '--out', scratch);
  assert.equal(collision.status, 2);
  assert.match(collision.stderr, /Output file already exists at .*comparison\.md/);
  assert.equal(await sha256(markdown), before);
  assert.deepEqual(await readdir(scratch), ['comparison.md']);

  const fresh = join(scratch, 'fresh');
  assert.deepEqual(await invoke('compare', working, candidate, '--out', fresh), { status: 1, stderr: '' });
  assert.match(await readFile(join(fresh, 'comparison.md'), 'utf8'), /Regression observed/);
});

test('concurrent CLI writers to the same destination keep exactly one matching report pair', async t => {
  const scratch = await scratchDirectory(t);
  const output = join(scratch, 'shared');
  const attempts = await Promise.all([working, candidate].map(async input => ({
    input, ...await invoke('replay', input, '--out', output),
  })));
  const winner = attempts.find(attempt => attempt.status === 0);
  assert.ok(winner);
  assert.equal(winner.stderr, '');
  const other = attempts.find(attempt => attempt !== winner);
  assert.equal(other?.status, 2);
  assert.match(other.stderr, /Output file already exists at .*result\.json/);
  assert.deepEqual((await readdir(output)).sort(), ['report.html', 'result.json']);
  const source: RunReport = JSON.parse(await readFile(winner.input, 'utf8'));
  const saved: RunReport = JSON.parse(await readFile(join(output, 'result.json'), 'utf8'));
  assert.equal(saved.runId, source.runId);
  assert.ok((await readFile(join(output, 'report.html'), 'utf8')).includes(saved.runId));
});

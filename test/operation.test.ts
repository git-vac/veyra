import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { OperationEvidence } from '../src/operation-evidence.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const baseline = fileURLToPath(new URL('../../examples/consumer/checks/baseline.json', import.meta.url));
const pin = (await readFile(new URL('../../examples/consumer/checks/baseline.sha256', import.meta.url), 'utf8')).trim();

async function prepare(t: TestContext) {
  const root = resolve(tmpdir());
  const directory = await mkdtemp(join(root, 'veyra-operation-'));
  assert.equal(dirname(resolve(directory)), root);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifact: OperationEvidence = JSON.parse(await readFile(baseline, 'utf8'));
  artifact.runId = randomUUID();
  return { directory, artifact };
}

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8',
    env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' } });
}

test('a candidate cannot supply a different baseline or rewrite the pinned policy', async t => {
  const { directory, artifact } = await prepare(t);
  const candidate = join(directory, 'candidate.json');
  await writeFile(candidate, JSON.stringify(artifact));
  const substituted = run('compare', candidate, baseline, '--baseline-sha256', pin, '--out', join(directory, 'invalid'));
  assert.equal(substituted.status, 2);
  assert.match(substituted.stderr, /baseline SHA-256 does not match/);
  assert.deepEqual(await readdir(directory), ['candidate.json']);

  artifact.policy.expectedValue = 'reviewed';
  await writeFile(candidate, JSON.stringify(artifact));
  const out = join(directory, 'incompatible');
  assert.equal(run('compare', baseline, candidate, '--baseline-sha256', pin, '--out', out).status, 2);
  const comparison = JSON.parse(await readFile(join(out, 'comparison.json'), 'utf8'));
  assert.equal(comparison.status, 'insufficient-evidence');
  assert.match(comparison.reasons.join(' '), /differs from the baseline policy/);
});

test('operation replay distinguishes a supplied foreign change from a missing independent snapshot', async t => {
  const { directory, artifact } = await prepare(t);
  const candidate = join(directory, 'candidate.json');
  const other = artifact.observation.after?.find(row => row.id === artifact.policy.protected.id);
  assert.ok(other);
  other.value = 'done';
  await writeFile(candidate, JSON.stringify(artifact));
  const changed = join(directory, 'changed');
  assert.equal(run('replay', candidate, '--out', changed).status, 1);
  assert.match(await readFile(join(changed, 'report.md'), 'utf8'), /other-tenant-remains-unchanged.*open.*done.*fail/);

  artifact.observation.after = null;
  artifact.observation.reason = 'Test observer unavailable.';
  await writeFile(candidate, JSON.stringify(artifact));
  const unavailable = join(directory, 'unavailable');
  assert.equal(run('compare', baseline, candidate, '--baseline-sha256', pin, '--out', unavailable).status, 2);
  const comparison = JSON.parse(await readFile(join(unavailable, 'comparison.json'), 'utf8'));
  assert.equal(comparison.status, 'insufficient-evidence');
  assert.ok(comparison.candidate.rules.every((rule: { status: string }) => rule.status === 'unknown'));
});

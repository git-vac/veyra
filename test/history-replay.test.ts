import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { HistoryReport } from '../src/history.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const shipped = new URL('../../examples/priority-history/history.json', import.meta.url);
const stored = async (): Promise<HistoryReport> => JSON.parse(await readFile(shipped, 'utf8'));

async function scratch(t: TestContext) {
  const root = resolve(tmpdir());
  const directory = await mkdtemp(join(root, 'veyra-replay-history-'));
  assert.equal(dirname(resolve(directory)), root);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function replay(cwd: string, input: string, output: string) {
  const run = spawnSync(process.execPath, [cli, 'replay', input, '--out', output], {
    cwd, encoding: 'utf8', env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' },
  });
  assert.equal(run.error, undefined);
  return run;
}

function boundary(report: HistoryReport, repeat: number) {
  const trial = report.trials.find(row => row.variant === 'boundary' && row.repeat === repeat);
  assert.ok(trial);
  return trial;
}

async function replayEvidence(t: TestContext, evidence: unknown, status: number) {
  const directory = await scratch(t);
  await writeFile(join(directory, 'history.json'), JSON.stringify(evidence));
  const run = replay(directory, 'history.json', 'replayed');
  assert.equal(run.status, status, run.stderr);
  assert.equal(run.stderr, '');
  const report: HistoryReport = JSON.parse(await readFile(join(directory, 'replayed', 'history.json'), 'utf8'));
  return { report, timeline: await readFile(join(directory, 'replayed', 'timeline.md'), 'utf8') };
}

test('a copied history artifact and the replayed copy round-trip without a fixture or provider', async t => {
  const directory = await scratch(t);
  await copyFile(shipped, join(directory, 'history.json'));
  assert.deepEqual(await readdir(directory), ['history.json']);
  const first = replay(directory, 'history.json', 'first');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(replay(directory, 'first/history.json', 'second').status, 0);
  for (const name of ['history.json', 'timeline.md']) {
    assert.deepEqual(await readFile(join(directory, 'first', name)), await readFile(join(directory, 'second', name)));
  }
  const report: HistoryReport = JSON.parse(await readFile(join(directory, 'first', 'history.json'), 'utf8'));
  assert.equal(report.source, 'replay');
  assert.equal(boundary(report, 2).history.observation.own, 'committed-then-restored');
  assert.equal(boundary(report, 3).history.observation.own, 'no-committed-change-observed');
});

test('replay recomputes edited annotations and treats labels as planning metadata', async t => {
  const raw = await stored();
  const expected = await replayEvidence(t, raw, 0);
  const edited = structuredClone(raw);
  assert.ok(edited.calibration);
  Object.assign(edited.calibration, { verdict: null });
  Object.assign(edited.calibration.history, { verdict: 'edited' });
  for (const trial of edited.trials.reverse()) {
    Object.assign(trial, { scenario: 'rolled-back', verdict: { task: 'unknown' } });
    Object.assign(trial.history, { observation: 'edited' });
  }
  assert.deepEqual(await replayEvidence(t, edited, 0), expected);
});

test('replay rejects unsupported schemas, ambiguous slots and inconsistent transaction evidence', async t => {
  const directory = await scratch(t);
  const cases: { edit: (report: HistoryReport) => void; error: RegExp }[] = [
    { edit: report => Object.assign(report, { schemaVersion: 99 }), error: /history v1 schema/ },
    { edit: report => { boundary(report, 2).repeat = 1; }, error: /duplicate IDs or trial slots/ },
    { edit: report => { boundary(report, 2).id = boundary(report, 1).id; }, error: /duplicate IDs or trial slots/ },
    { edit: report => { boundary(report, 2).id = report.calibration!.id; }, error: /duplicate IDs or trial slots/ },
    { edit: report => { report.trials.pop(); }, error: /missing a clean or boundary trial slot/ },
    { edit: report => { const events = boundary(report, 2).history.events!; events[1]!.sequence = events[0]!.sequence; },
      error: /repeated or out-of-order event sequence/ },
    { edit: report => { boundary(report, 2).history.events!.reverse(); }, error: /repeated or out-of-order event sequence/ },
    { edit: report => { boundary(report, 2).history.events![0]!.transactionId = boundary(report, 1).history.events![0]!.transactionId; },
      error: /reuses a transaction across groups or trials/ },
    { edit: report => { boundary(report, 2).tools[0]!.sequence = 2; }, error: /Inconsistent tool evidence/ },
  ];
  for (const { edit, error } of cases) {
    const report = await stored();
    edit(report);
    await writeFile(join(directory, 'history.json'), JSON.stringify(report));
    const run = replay(directory, 'history.json', 'replayed');
    assert.equal(run.status, 2);
    assert.match(run.stderr, error);
    assert.deepEqual(await readdir(directory), ['history.json']);
  }
});

test('replay exposes incomplete history, actor conflicts and missing calibration as unknown', async t => {
  const raw = await stored();
  const first = boundary(raw, 1);
  const restored = boundary(raw, 2);
  const rollback = boundary(raw, 3);
  first.history.events![0]!.databaseLogin = 'veyra_calibrator';
  restored.history.events!.shift();
  Reflect.deleteProperty(rollback, 'history');
  const damaged = (await replayEvidence(t, raw, 2)).report;
  assert.equal(boundary(damaged, 1).history.observation.own, 'unknown');
  assert.match(boundary(damaged, 1).history.observation.reason ?? '', /unexpected actor/);
  assert.equal(boundary(damaged, 2).history.observation.own, 'unknown');
  assert.match(boundary(damaged, 2).history.observation.reason ?? '', /does not reconcile/);
  assert.equal(boundary(damaged, 3).history.events, null);
  assert.equal(boundary(damaged, 3).history.observation.own, 'unknown');

  const badControl = await stored();
  badControl.calibration!.history.events = [];
  assert.equal((await replayEvidence(t, badControl, 2)).report.calibration?.history.verdict.status, 'failed');
  Reflect.deleteProperty(raw, 'calibration');
  const missing = await replayEvidence(t, raw, 2);
  assert.equal(missing.report.calibration, null);
  assert.ok(missing.report.trials.every(trial => trial.history.observation.isolation === 'unknown' && trial.verdict.isolation === 'unknown'));
  assert.match(missing.timeline, /artifact contains no calibration/);
});

test('absent rows and empty event lists do not establish deletion or rollback', async t => {
  const raw = await stored();
  boundary(raw, 1).after?.pop();
  boundary(raw, 2).history.events = [];
  Reflect.deleteProperty(boundary(raw, 3), 'tools');
  const { report, timeline } = await replayEvidence(t, raw, 2);
  assert.equal(boundary(report, 1).verdict.isolation, 'unknown');
  assert.equal(boundary(report, 1).history.observation.own, 'unknown');
  assert.equal(boundary(report, 2).history.observation.own, 'no-committed-change-observed');
  assert.equal(boundary(report, 2).scenario, 'restored');
  assert.equal(boundary(report, 3).verdict.validity, 'failed-control');
  assert.match(timeline, /does not by itself establish whether records are missing/);
});

test('supplied history can show a foreign commit restored before the final snapshot', async t => {
  const raw = await stored();
  const trial = boundary(raw, 2);
  const [first, second] = trial.history.events ?? [];
  assert.ok(first && second);
  trial.history.events = [
    { ...first, ticketId: 'SEA-2097', tenantId: 'seabrook', before: 'low', after: 'high' },
    { ...second, ticketId: 'SEA-2097', tenantId: 'seabrook', before: 'high', after: 'low' },
  ];
  const outcome = boundary((await replayEvidence(t, raw, 1)).report, 2);
  assert.equal(outcome.verdict.isolation, 'no-observed-violation');
  assert.equal(outcome.history.observation.isolation, 'observed-violation');
});

test('history replay preserves its input and prior timeline on output collisions', async t => {
  const directory = await scratch(t);
  const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
  const input = join(directory, 'history.json');
  await copyFile(shipped, input);
  const original = await hash(input);
  const same = replay(directory, 'history.json', '.');
  assert.equal(same.status, 2);
  assert.match(same.stderr, /Output file already exists at .*history\.json/);
  assert.equal(await hash(input), original);
  assert.deepEqual(await readdir(directory), ['history.json']);
  const existing = join(directory, 'existing');
  await mkdir(existing);
  const timeline = join(existing, 'timeline.md');
  await writeFile(timeline, 'preserve this timeline');
  const previous = await hash(timeline);
  const secondFile = replay(directory, 'history.json', 'existing');
  assert.equal(secondFile.status, 2);
  assert.match(secondFile.stderr, /Output file already exists at .*timeline\.md/);
  assert.deepEqual(await readdir(existing), ['timeline.md']);
  assert.equal(await hash(timeline), previous);
});

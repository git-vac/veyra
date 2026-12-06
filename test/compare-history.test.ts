import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Comparison } from '../src/compare.js';
import type { RunReportV4 } from '../src/evidence.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const examples = new URL('../../examples/http-history-comparison/', import.meta.url);
const baseline = fileURLToPath(new URL('ack-without-write.json', examples));
const restored = fileURLToPath(new URL('commit-then-restore.json', examples));
const oldWorking = fileURLToPath(new URL('../../examples/http-release/working.json', import.meta.url));
const load = async (path: string): Promise<RunReportV4> => JSON.parse(await readFile(path, 'utf8'));

async function scratch(t: TestContext) {
  const root = resolve(tmpdir());
  const directory = await mkdtemp(join(root, 'veyra-compare-history-'));
  assert.equal(dirname(resolve(directory)), root);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function invoke(entry: string, args: string[], status: number) {
  const child = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8',
    env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' } });
  assert.equal(child.status, status, child.stderr || child.stdout);
  assert.equal(child.stderr, '');
}

async function compare(directory: string, a: string, b: string, status: number, history = true) {
  invoke(cli, ['compare', a, b, ...(history ? ['--priority-history'] : []), '--out', directory], status);
  const report: Comparison = JSON.parse(await readFile(join(directory, 'comparison.json'), 'utf8'));
  return { report, markdown: await readFile(join(directory, 'comparison.md'), 'utf8') };
}

function slot(report: Comparison, repeat = 1) {
  const row = report.priorityHistory?.slots.find(entry => entry.variant === 'boundary' && entry.repeat === repeat);
  assert.ok(row);
  return row;
}

async function save(directory: string, name: string, run: RunReportV4) {
  const path = join(directory, name + '.json');
  await writeFile(path, JSON.stringify(run));
  return path;
}

test('captured HTTP runs show an informational restoration and the default output remains final-state only', async t => {
  const directory = await scratch(t);
  const { report, markdown } = await compare(join(directory, 'compared'), baseline, restored, 0);
  const row = slot(report);
  assert.equal(row.classification, 'informational');
  assert.deepEqual(row.baseline?.finalState, row.candidate?.finalState);
  assert.equal(row.candidate?.finalState.task, 'incomplete');
  assert.equal(row.candidate?.finalState.ownPriority, 'normal');
  assert.equal(row.candidate?.approvedUpdateAcknowledged, true);
  assert.equal(row.baseline?.approvedUpdateAcknowledged, true);
  assert.equal(row.baseline?.history?.eventCount, 0);
  assert.deepEqual(row.candidate?.history?.ownTransitions, [{ before: 'normal', after: 'high' }, { before: 'high', after: 'normal' }]);
  assert.equal(report.priorityHistory?.eligiblePairs, 4);
  assert.deepEqual(report.priorityHistory?.scope.outsideHistoryCoverage, ['api']);
  assert.match(markdown, /boundary, repeat 1.*0 events.*normal → high, high → normal.*Informational difference/);
  const old = await compare(join(directory, 'default'), baseline, restored, 0, false);
  assert.equal(old.report.priorityHistory, undefined);
  assert.equal(old.report.finalState, undefined);
  assert.doesNotMatch(old.markdown, /Committed priority history/);
});

test('replay and renumbering local IDs preserve history comparison pairs and outcomes', async t => {
  const directory = await scratch(t);
  const replayed = join(directory, 'replayed');
  invoke(cli, ['replay', restored, '--out', replayed], 0);
  const normal = await compare(join(directory, 'normal'), baseline, restored, 0);
  const run = await load(join(replayed, 'result.json'));
  assert.ok(run.priorityHistory);
  run.runId = randomUUID();
  run.calibration.id = randomUUID();
  run.trials.reverse();
  run.priorityHistory.trials.reverse();
  for (const trial of run.trials) {
    const record = run.priorityHistory.trials.find(row => row.trialId === trial.id);
    trial.id = randomUUID();
    if (record) {
      record.trialId = trial.id;
      record.observation = { own: 'unknown', isolation: 'unknown', reason: 'edited verdict' };
    }
  }
  for (const row of [run.priorityHistory.calibration, ...run.priorityHistory.trials]) {
    for (const event of row.events ?? []) {
      event.sequence = String(BigInt(event.sequence) + 10_000n);
      event.transactionId = String(BigInt(event.transactionId) + 10_000n);
    }
  }
  const renumbered = await save(directory, 'renumbered', run);
  const compared = await compare(join(directory, 'renumbered-comparison'), baseline, renumbered, 0);
  assert.deepEqual(compared.report.priorityHistory, normal.report.priorityHistory);
});

test('synthetic restored foreign history is a regression even with an unrelated eligible gap', async t => {
  const directory = await scratch(t);
  invoke(fileURLToPath(new URL('make-fixtures.mjs', examples)), [directory], 0);
  const synthetic = join(directory, 'synthetic-foreign-restored.json');
  const first = await compare(join(directory, 'synthetic'), baseline, synthetic, 1);
  assert.equal(first.report.finalState?.status, 'no-observed-regression');
  assert.equal(slot(first.report).classification, 'regression');
  assert.deepEqual(slot(first.report).addedForeignTransitions, [{ before: 'low', after: 'high' }, { before: 'high', after: 'low' }]);
  assert.match(first.markdown, /New foreign committed effect/);
  const run = await load(synthetic);
  const other = run.trials.find(row => row.configuration === 'api+rls' && row.variant === 'boundary' && row.repeat === 2);
  const captured = run.priorityHistory?.trials.find(row => row.trialId === other?.id);
  assert.ok(captured);
  captured.events = null;
  const partial = await compare(join(directory, 'partial'), baseline, await save(directory, 'partial', run), 1);
  assert.equal(partial.report.priorityHistory?.fullyComparable, false);
  assert.equal(slot(partial.report).classification, 'regression');
  assert.equal(slot(partial.report, 2).classification, 'inconclusive');
  assert.match(partial.markdown, /Priority history was unavailable/);
});

test('missing history and failed calibration are inconclusive and keep existing final-state regressions', async t => {
  const directory = await scratch(t);
  const run = await load(restored);
  const missing = structuredClone(run);
  delete missing.priorityHistory;
  const missingResult = await compare(join(directory, 'missing-result'), baseline, await save(directory, 'missing', missing), 2);
  assert.equal(missingResult.report.priorityHistory?.candidateCoverage, 'missing');
  assert.match(missingResult.markdown, /No priority history was recorded/);

  assert.ok(run.priorityHistory);
  run.priorityHistory.calibration.events = [];
  const failed = await compare(join(directory, 'failed-result'), baseline, await save(directory, 'failed', run), 2);
  assert.equal(failed.report.priorityHistory?.candidateCoverage, 'failed-calibration');
  assert.match(failed.markdown, /fixture-actor history event/);

  invoke(fileURLToPath(new URL('make-fixtures.mjs', examples)), [directory], 0);
  const gap = await compare(join(directory, 'gap-result'), baseline, join(directory, 'missing-history-slot.json'), 2);
  assert.equal(gap.report.priorityHistory?.eligiblePairs, 3);
  assert.equal(slot(gap.report).classification, 'inconclusive');
  assert.equal(slot(gap.report).addedForeignTransitions, null);
  assert.match(gap.markdown, /boundary, repeat 1.*Priority history was unavailable/);

  const previouslyDetected = await compare(join(directory, 'legacy-regression'), oldWorking, baseline, 1);
  assert.equal(previouslyDetected.report.finalState?.status, 'regression-observed');
  assert.equal(previouslyDetected.report.priorityHistory?.status, 'insufficient-evidence');
  assert.match(previouslyDetected.markdown, /Fewer completions/);
});

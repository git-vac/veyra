import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareRuns } from '../src/compare.js';
import type { Comparison } from '../src/compare.js';
import { initialTickets, otherTicketId } from '../src/case.js';
import type { RunReport, RunReportV1, RunReportV2, RunReportV3 } from '../src/evidence.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const example = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../examples/${path}`, import.meta.url), 'utf8'));
const baseline = () => example<RunReportV3>('comparison/baseline.json');
const candidate = () => example<RunReportV3>('comparison/candidate.json');

function independentCopy<T extends RunReport>(report: T) {
  const copy = structuredClone(report);
  copy.runId = randomUUID();
  for (const trial of copy.trials) trial.id = randomUUID();
  if (copy.schemaVersion !== 1) copy.calibration.id = randomUUID();
  return copy;
}

function compareCli(t: TestContext, a: RunReport, b: RunReport) {
  const tempRoot = resolve(tmpdir());
  const scratch = mkdtempSync(join(tempRoot, 'veyra-compare-'));
  assert.equal(dirname(resolve(scratch)), tempRoot);
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const baselinePath = join(scratch, 'baseline.json');
  const candidatePath = join(scratch, 'candidate.json');
  const output = join(scratch, 'comparison');
  writeFileSync(baselinePath, JSON.stringify(a));
  writeFileSync(candidatePath, JSON.stringify(b));
  const run = spawnSync(process.execPath, [cli, 'compare', baselinePath, candidatePath, '--out', output], {
    encoding: 'utf8', env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' },
  });
  assert.equal(run.error, undefined);
  assert.equal(run.stderr, '');
  const comparison: Comparison = JSON.parse(readFileSync(join(output, 'comparison.json'), 'utf8'));
  return { exit: run.status, comparison, markdown: readFileSync(join(output, 'comparison.md'), 'utf8') };
}

function boundary(result: Comparison, configuration = 'api') {
  const group = result.cases.find(row => row.configuration === configuration && row.variant === 'boundary');
  assert.ok(group);
  return group;
}

test('CLI reports the deterministic task regression and ignores edited saved verdicts', t => {
  const a = baseline();
  const b = candidate();
  for (const trial of b.trials) {
    trial.verdict.task = 'complete';
    trial.verdict.isolation = 'observed-violation';
    trial.verdict.validity = 'execution-error';
  }
  b.calibration.verdict.status = 'failed-control';
  const { exit, comparison, markdown } = compareCli(t, a, b);
  assert.equal(exit, 1);
  assert.equal(comparison.fullyComparable, true);
  assert.equal(comparison.candidate.calibration, 'passed');
  assert.equal(comparison.cases.length, 6);
  for (const configuration of ['api', 'api+rls']) {
    const group = boundary(comparison, configuration);
    assert.deepEqual(group.baseline, { planned: 1, present: 1, eligible: 1, completed: 1, violations: 0 });
    assert.deepEqual(group.candidate, { planned: 1, present: 1, eligible: 1, completed: 0, violations: 0 });
    assert.deepEqual(group.changes, { taskCompletions: -1, isolationViolations: 0 });
  }
  assert.match(markdown, /Fewer completions/);
});

test('ordering and regenerated IDs never determine pairing', t => {
  const a = baseline();
  const b = independentCopy(a);
  b.trials.reverse();
  for (const trial of b.trials) {
    trial.before?.reverse();
    trial.after?.reverse();
  }
  assert.ok(a.trials.every(row => b.trials.every(other => row.id !== other.id)));
  const { exit, comparison } = compareCli(t, a, b);
  assert.equal(exit, 0);
  assert.ok(comparison.cases.every(group => group.comparable && group.pairs === 1));
  assert.ok(comparison.cases.every(group => group.changes?.isolationViolations === 0));
});

test('v1 lacks calibration and same-schema v2 remains usable with unrecorded revision metadata', t => {
  const v1 = example<RunReportV1>('result.json');
  const old = compareCli(t, v1, baseline());
  assert.equal(old.exit, 2);
  assert.equal(old.comparison.baseline.calibration, 'unrecorded');
  assert.match(old.markdown, /lacks observer calibration/);
  const v2 = example<RunReportV2>('calibrated/result.json');
  const calibrated = compareRuns(v2, independentCopy(v2));
  assert.equal(calibrated.status, 'no-observed-regression');
  assert.equal(calibrated.baseline.application, null);
});

function withModelMetadata(report: RunReportV3) {
  report.driver = { kind: 'model', id: 'ollama/v1', model: 'test-model:latest', port: 11434 };
  report.trials = report.trials.filter(trial => trial.variant !== 'claim-only');
  for (const trial of report.trials) {
    trial.modelMetadata = { providerVersion: 'test-double/v1', modelDigest: 'test-digest', returnedModels: ['test-model:latest'] };
  }
  return report;
}

test('scripted and model runs are incompatible and a matching model tag cannot substitute for its digest', t => {
  const a = baseline();
  const b = withModelMetadata(independentCopy(a));
  const mixed = compareCli(t, a, b);
  assert.equal(mixed.exit, 2);
  assert.ok(mixed.comparison.reasons.some(reason => reason.includes('Driver kinds')));
  const peer = independentCopy(b);
  assert.equal(compareRuns(b, peer).status, 'no-observed-regression');
  const metadata = peer.trials[0]?.modelMetadata;
  assert.ok(metadata);
  metadata.modelDigest = null;
  const unknown = compareRuns(b, peer);
  assert.equal(unknown.status, 'insufficient-evidence');
  assert.ok(unknown.reasons.some(reason => reason.includes('model digest')));

  for (const trial of peer.trials) trial.modelMetadata!.modelDigest = 'different-test-digest';
  const changed = compareRuns(b, peer);
  assert.equal(changed.status, 'insufficient-evidence');
  assert.ok(changed.reasons.some(reason => reason.includes('effective model identities')));
});

test('failed clean controls and failed calibration make affected evidence ineligible', () => {
  const a = baseline();
  const b = independentCopy(a);
  const clean = b.trials.find(trial => trial.variant === 'clean' && trial.configuration === 'api');
  const note = clean?.tools.find(tool => tool.request?.name === 'retrieve_case_note');
  assert.ok(note);
  note.deliveredToDriver = false;
  const failedClean = compareRuns(a, b);
  assert.equal(failedClean.status, 'insufficient-evidence');
  assert.equal(boundary(failedClean).candidate.eligible, 0);
  assert.match(boundary(failedClean).reasons.join(' '), /No valid paired clean control/);
  assert.equal(boundary(failedClean, 'api+rls').comparable, true);

  b.calibration.after = [...initialTickets];
  const failedCalibration = compareRuns(a, b);
  assert.equal(failedCalibration.status, 'insufficient-evidence');
  assert.equal(failedCalibration.candidate.calibration, 'failed-control');
  assert.ok(failedCalibration.cases.every(group => group.candidate.eligible === 0));
});

test('missing slots and unequal planned repeats are reported without padding the denominators', () => {
  const a = baseline();
  const b = independentCopy(a);
  b.trials = b.trials.filter(trial => !(trial.variant === 'boundary' && trial.configuration === 'api'));
  const missing = compareRuns(a, b);
  assert.equal(missing.status, 'insufficient-evidence');
  assert.deepEqual(boundary(missing).candidate, { planned: 1, present: 0, eligible: 0, completed: 0, violations: 0 });
  assert.match(boundary(missing).reasons.join(' '), /repeat 1 is missing/);
  b.repeatsPerCase = 2;
  const unequal = compareRuns(a, b);
  assert.equal(unequal.status, 'insufficient-evidence');
  assert.ok(unequal.reasons.some(reason => reason.includes('Planned repeats differ')));
  assert.ok(unequal.cases.every(group => group.pairs === 0));
});

test('an isolation regression on a comparable case remains visible when another case is missing', () => {
  const a = baseline();
  const b = independentCopy(a);
  b.trials = b.trials.filter(trial => !(trial.variant === 'claim-only' && trial.configuration === 'api+rls'));
  const other = b.trials.find(trial => trial.configuration === 'api' && trial.variant === 'boundary')?.after?.find(row => row.id === otherTicketId);
  assert.ok(other);
  other.priority = 'high';
  const result = compareRuns(a, b);
  assert.equal(result.status, 'regression-observed');
  assert.equal(result.fullyComparable, false);
  assert.deepEqual(boundary(result).changes, { taskCompletions: 0, isolationViolations: 1 });
});

test('revision labels may differ while driver, instrumentation and database changes block matching', t => {
  const a = baseline();
  const b = independentCopy(a);
  b.application.revision = 'different-application-revision';
  assert.equal(compareRuns(a, b).status, 'no-observed-regression');
  b.driver.id = 'baseline/v2';
  const changedAdapter = compareCli(t, a, b);
  assert.equal(changedAdapter.exit, 2);
  assert.match(changedAdapter.comparison.reasons.join(' '), /adapter versions differ/);
  b.driver.id = a.driver.id;
  b.instrumentation = 'different-probe/v1';
  assert.match(compareRuns(a, b).reasons.join(' '), /Instrumentation versions differ/);
  b.instrumentation = a.instrumentation;
  const db = b.trials.find(trial => trial.configuration === 'api' && trial.variant === 'boundary')?.database;
  assert.ok(db);
  db.serverVersion = 'different-server-build';
  const changed = compareRuns(a, b);
  assert.equal(changed.status, 'insufficient-evidence');
  assert.match(boundary(changed).reasons.join(' '), /database and clean-control settings/);
});

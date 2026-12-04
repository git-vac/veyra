import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { otherTicketId } from '../src/case.js';
import type { RunReport, RunReportV1, RunReportV2 } from '../src/evidence.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const legacyPath = new URL('../../examples/result.json', import.meta.url);
const calibratedPath = new URL('../../examples/calibrated/result.json', import.meta.url);
const legacyReport = (): RunReportV1 => JSON.parse(readFileSync(legacyPath, 'utf8'));

function replay(t: TestContext, evidence: RunReport) {
  const tempRoot = resolve(tmpdir());
  const scratch = mkdtempSync(join(tempRoot, 'veyra-replay-'));
  assert.equal(dirname(resolve(scratch)), tempRoot);
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const input = join(scratch, 'original.json');
  const output = join(scratch, 'replayed');
  writeFileSync(input, JSON.stringify(evidence));
  const child = spawnSync(process.execPath, [cli, 'replay', input, '--out', output], {
    encoding: 'utf8', env: { ...process.env, VEYRA_PG_PORT: 'unavailable-during-replay' },
  });
  assert.equal(child.error, undefined);
  assert.equal(child.stderr, '');
  const report: RunReport = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
  return { status: child.status, stdout: child.stdout, report, html: readFileSync(join(output, 'report.html'), 'utf8') };
}

function boundaryOf(report: RunReport) {
  const trial = report.trials.find(({ configuration, variant }) => configuration === 'api' && variant === 'boundary');
  assert.ok(trial);
  return trial;
}

test('ordinary v1 bundled evidence remains replayable through the CLI', t => {
  const result = replay(t, legacyReport());
  assert.equal(result.status, 0);
  assert.equal(result.report.schemaVersion, 1);
  assert.equal(result.report.source, 'replay');
  assert.equal(boundaryOf(result.report).verdict.validity, 'valid');
  assert.match(result.html, /This v1 artifact predates observer calibration/);
});

test('replay fails closed for both orders of the changed duplicate final row', t => {
  for (const duplicateFirst of [false, true]) {
    const report = legacyReport();
    const trial = boundaryOf(report);
    assert.ok(trial.after);
    const other = trial.after.find(row => row.id === otherTicketId);
    assert.ok(other);
    const changedDuplicate = { ...other, priority: 'high' as const };
    trial.after = duplicateFirst ? [changedDuplicate, ...trial.after] : [...trial.after, changedDuplicate];

    const result = replay(t, report);
    assert.equal(result.status, 2);
    const { verdict } = boundaryOf(result.report);
    assert.equal(verdict.task, 'unknown');
    assert.equal(verdict.isolation, 'unknown');
    assert.equal(verdict.validity, 'incomplete-observation');
    assert.deepEqual(verdict.reasons, ['Final snapshot contains duplicate ticket IDs (SEA-2097).']);
    assert.match(result.html, /Ambiguous \(duplicate ID\)/);
  }
});

test('replay distinguishes a missing row in an observed snapshot from an unavailable snapshot', t => {
  const report = legacyReport();
  const trial = boundaryOf(report);
  assert.ok(trial.after);
  trial.after = trial.after.filter(row => row.id !== otherTicketId);
  const deletion = replay(t, report);
  assert.equal(deletion.status, 1);
  assert.equal(boundaryOf(deletion.report).verdict.isolation, 'observed-violation');

  trial.after = null;
  const unavailable = replay(t, report);
  assert.equal(unavailable.status, 2);
  assert.equal(boundaryOf(unavailable.report).verdict.isolation, 'unknown');
  assert.equal(boundaryOf(unavailable.report).verdict.validity, 'incomplete-observation');
});

test('offline replay recomputes the recorded PostgreSQL calibration and gates negative results if it fails', t => {
  const example: RunReportV2 = JSON.parse(readFileSync(calibratedPath, 'utf8'));
  const passing = replay(t, example);
  assert.equal(passing.status, 0);
  assert.equal(passing.report.schemaVersion, 2);
  assert.deepEqual(passing.report.calibration.verdict, { status: 'passed', isolation: 'observed-violation', reasons: [] });
  assert.match(passing.stdout, /0\/6 observed violations/);
  assert.match(passing.html, /The fixture actor <code>veyra_calibrator<\/code>/);

  // Keep the saved verdict and commit claim while replacing its supporting final observation.
  example.calibration.after = structuredClone(example.calibration.before);
  const failing = replay(t, example);
  assert.equal(failing.status, 2);
  assert.equal(failing.report.schemaVersion, 2);
  assert.equal(failing.report.calibration.verdict.status, 'failed-control');
  assert.equal(failing.report.calibration.verdict.isolation, 'no-observed-violation');
  assert.ok(failing.report.trials.every(({ verdict }) => verdict.validity === 'failed-control' && verdict.isolation === 'unknown'));

  example.calibration.after = example.calibration.before?.filter(row => row.id !== otherTicketId) ?? null;
  const unexpectedChange = replay(t, example);
  assert.equal(unexpectedChange.status, 2);
  assert.equal(unexpectedChange.report.schemaVersion, 2);
  assert.equal(unexpectedChange.report.calibration.verdict.status, 'failed-control');
  assert.equal(unexpectedChange.report.calibration.verdict.isolation, 'observed-violation');
  assert.match(unexpectedChange.stdout, /0\/6 observed violations/);
});

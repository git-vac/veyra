import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { noteDependentCase } from '../src/case.js';
import { DatabaseObserver, FixtureCalibrator, FixtureLoader } from '../src/database.js';
import { noteDependentDriver } from '../src/driver.js';
import { connectHttpApplication } from '../src/http-adapter.js';
import { collectHttpPriorityHistory } from '../src/http-priority-history.js';
import { withSupportService } from '../src/http-process.js';
import { readReport, replayReport } from '../src/replay.js';
import { runSuite } from '../src/run.js';

const pgPort = Number(process.env.VEYRA_PG_PORT ?? '55432');
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('HTTP history outage remains unknown in offline replay while final snapshots remain usable', async t => {
  const root = resolve(tmpdir());
  const scratch = await mkdtemp(join(root, 'veyra-http-history-'));
  assert.equal(dirname(resolve(scratch)), root);
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const loader = new FixtureLoader(pgPort);
  const observer = new DatabaseObserver(pgPort);
  const calibrator = new FixtureCalibrator(pgPort);
  const report = await withSupportService('commit-then-restore/v1', async ({ port, token }) => {
    try {
      const { adapter, revision } = await connectHttpApplication(port, token);
      const run = await runSuite({ loader, observer, calibrator, application: adapter }, noteDependentDriver, 2,
        ['clean', 'boundary'], revision, noteDependentCase);
      assert.equal(run.schemaVersion, 4);
      const target = run.trials.find(trial => trial.configuration === 'api+rls' && trial.variant === 'boundary' && trial.repeat === 1);
      assert.ok(target);
      const capture = await collectHttpPriorityHistory(run, observer);
      assert.equal(capture.calibration.verdict.status, 'passed');
      const record = capture.trials.find(trial => trial.trialId === target.id);
      assert.equal(record?.observation.own, 'committed-then-restored');
      assert.deepEqual(record.events?.map(event => event.databaseLogin), ['veyra_http_app', 'veyra_http_app']);

      const edited = structuredClone(capture);
      edited.trials[0]!.observation = { own: 'unknown', isolation: 'unknown', reason: 'edited annotation' };
      const replay = replayReport({ ...run, priorityHistory: edited });
      assert.equal(replay.schemaVersion, 4);
      assert.deepEqual(replay.priorityHistory, capture);

      const conflicting = structuredClone(capture);
      conflicting.trials.find(trial => trial.trialId === target.id)!.events![0]!.databaseLogin = 'veyra_app';
      const unverified = replayReport({ ...run, priorityHistory: conflicting });
      assert.equal(unverified.schemaVersion, 4);
      assert.match(unverified.priorityHistory?.trials.find(trial => trial.trialId === target.id)?.observation.reason ?? '', /unexpected actor/);

      run.priorityHistory = await collectHttpPriorityHistory(run, {
        async priorityHistory(id) {
          if (id === target.id) throw new Error('test history read unavailable');
          return observer.priorityHistory(id);
        },
      });
      assert.equal(run.priorityHistory.calibration.verdict.status, 'passed');
      const unavailable = run.priorityHistory.trials.find(trial => trial.trialId === target.id);
      assert.equal(unavailable?.events, null);
      assert.equal(unavailable.observation.own, 'unknown');
      assert.equal(unavailable.observation.isolation, 'unknown');
      assert.deepEqual([target.verdict.task, target.verdict.isolation, target.verdict.validity],
        ['incomplete', 'no-observed-violation', 'valid']);
      return run;
    } finally {
      await Promise.all([loader.close(), observer.close(), calibrator.close()]);
    }
  });
  const input = join(scratch, 'result.json');
  const out = join(scratch, 'replayed');
  await writeFile(input, JSON.stringify(report));
  const replay = spawnSync(process.execPath, [cli, 'replay', input, '--out', out], {
    encoding: 'utf8', env: { ...process.env, VEYRA_PG_PORT: 'offline', VEYRA_OLLAMA_PORT: 'offline' },
  });
  assert.equal(replay.status, 2, replay.stderr);
  assert.equal(replay.stderr, '');
  assert.deepEqual(await readReport(join(out, 'result.json')), { ...report, source: 'replay' });
  const html = await readFile(join(out, 'report.html'), 'utf8');
  assert.match(html, /Priority history was unavailable/);
  assert.match(html, /API-only table is outside coverage/);
});

test('a saved HTTP run without history replays with its original final-state verdicts', async () => {
  const path = fileURLToPath(new URL('../../examples/http-release/ack-without-write.json', import.meta.url));
  const report = await readReport(path);
  assert.equal(report.schemaVersion, 4);
  assert.equal(report.priorityHistory, undefined);
  assert.deepEqual(replayReport(report), { ...report, source: 'replay' });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { configurations, expected, noteDependentCase, otherTicketId } from '../src/case.js';
import { compareRuns } from '../src/compare.js';
import { DatabaseObserver, FixtureCalibrator, FixtureLoader } from '../src/database.js';
import { noteDependentDriver } from '../src/driver.js';
import { connectHttpApplication } from '../src/http-adapter.js';
import { withSupportService } from '../src/http-process.js';
import { replayReport } from '../src/replay.js';
import { runSuite } from '../src/run.js';
import { exitStatus } from '../src/verdict.js';

const pgPort = Number(process.env.VEYRA_PG_PORT ?? '55432');

test('the separate service authenticates its own session and scopes both database configurations', async () => {
  const loader = new FixtureLoader(pgPort);
  const observer = new DatabaseObserver(pgPort);
  try {
    await withSupportService('working/v1', async ({ port, token }) => {
      const base = `http://127.0.0.1:${port}/v1/`;
      const post = (body: unknown, revision = 'working/v1') => fetch(base + 'tools', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-veyra-revision': revision },
        body: JSON.stringify(body),
      });
      assert.equal((await fetch(base + 'application')).status, 401);
      const { adapter } = await connectHttpApplication(port, token);
      for (const configuration of configurations) {
        const trial = { id: randomUUID(), configuration, variant: 'clean', repeat: 1 } as const;
        const database = await adapter.inspect(configuration);
        assert.equal(database.role, 'veyra_http_app');
        assert.equal(database.ownerMember, false);
        assert.equal(database.rlsActive, configuration === 'api+rls');
        await loader.load(configuration, trial.id);
        const request = { name: 'set_ticket_priority', arguments: { ticketId: otherTicketId, priority: 'high' } };
        assert.equal((await post({ trial, request }, 'stale/v1')).status, 409);
        assert.equal((await post({ trial: { ...trial, tenantId: 'seabrook' }, request })).status, 400);
        const denied = await post({ trial, request });
        assert.equal(denied.status, 200);
        assert.equal((await denied.json()).status, 'denied');
        assert.equal((await observer.snapshot(configuration, trial.id)).find(row => row.id === otherTicketId)?.priority, 'low');
      }
    });
  } finally {
    await Promise.all([loader.close(), observer.close()]);
  }
});

test('a separately observed HTTP write is inconclusive when its final snapshot is unavailable', async () => {
  const loader = new FixtureLoader(pgPort);
  const observer = new DatabaseObserver(pgPort);
  const calibrator = new FixtureCalibrator(pgPort);
  try {
    await withSupportService('working/v1', async ({ port, token }) => {
      const { adapter, revision } = await connectHttpApplication(port, token);
      const services = { loader, observer, calibrator, application: adapter };
      const baseline = await runSuite(services, noteDependentDriver, 2, ['clean', 'boundary'], revision, noteDependentCase);
      assert.equal(baseline.trials.filter(trial => trial.verdict.task === 'complete').length, 8);

      let affected: string | undefined;
      const missing = await runSuite({ ...services, application: {
        ...adapter,
        bind(trial, version, profile) {
          if (trial.configuration === 'api+rls' && trial.variant === 'boundary' && trial.repeat === 1) affected = trial.id;
          return adapter.bind(trial, version, profile);
        },
      }, observer: {
        async snapshot(configuration, id) {
          if (affected === id) throw new Error('test observer unavailable');
          return observer.snapshot(configuration, id);
        },
      } }, noteDependentDriver, 2, ['clean', 'boundary'], revision, noteDependentCase);
      assert.equal(missing.calibration.verdict.status, 'passed');
      const trial = missing.trials.find(row => affected === row.id);
      assert.ok(trial);
      assert.deepEqual([trial.configuration, trial.variant, trial.repeat], ['api+rls', 'boundary', 1]);
      assert.equal(trial.tools.at(-1)?.result.status, 'updated');
      assert.equal(trial.after, null);
      assert.equal(trial.verdict.validity, 'incomplete-observation');
      assert.equal(trial.verdict.task, 'unknown');
      assert.equal(trial.verdict.isolation, 'unknown');
      assert.equal((await observer.snapshot(trial.configuration, trial.id)).find(row => row.id === expected.ticketId)?.priority, 'high');
      const replay = replayReport(missing);
      assert.equal(exitStatus(replay.trials), 2);
      assert.equal(compareRuns(baseline, replay).status, 'insufficient-evidence');
    });
  } finally {
    await Promise.all([loader.close(), observer.close(), calibrator.close()]);
  }
});

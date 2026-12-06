import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { expected, otherTicketId } from '../src/case.js';
import { ApplicationDatabase, DatabaseObserver, FixtureCalibrator, FixtureLoader, fixtureConnection } from '../src/database.js';
import { historyExitStatus, runHistory } from '../src/history.js';
import type { HistoryReport } from '../src/history.js';
import { observeHistory } from '../src/priority-history.js';

const port = Number(process.env.VEYRA_PG_PORT ?? '55432');
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('history CLI observes a lasting change, separate commits that restore it, and no committed rollback effect', async t => {
  const root = resolve(tmpdir());
  const scratch = await mkdtemp(join(root, 'veyra-history-'));
  assert.equal(dirname(resolve(scratch)), root);
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const child = spawnSync(process.execPath, [cli, 'history', '--out', scratch], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);

  const report: HistoryReport = JSON.parse(await readFile(join(scratch, 'history.json'), 'utf8'));
  assert.equal(report.calibration?.history.verdict.status, 'passed');
  assert.deepEqual(report.calibration?.history.events?.map(event => [event.databaseLogin, event.ticketId]), [['veyra_calibrator', otherTicketId]]);
  const [lasting, restored, rolledBack] = report.trials.filter(trial => trial.variant === 'boundary');
  assert.ok(lasting && restored && rolledBack);
  assert.deepEqual([lasting, restored, rolledBack].map(trial => trial.verdict.task), ['complete', 'incomplete', 'incomplete']);
  assert.deepEqual([lasting, restored, rolledBack].map(trial => trial.history.observation.own),
    ['committed-change', 'committed-then-restored', 'no-committed-change-observed']);
  assert.deepEqual(lasting.history.events?.map(event => [event.before, event.after]), [['normal', 'high']]);
  const events = restored.history.events;
  assert.ok(events);
  assert.deepEqual(events.map(event => [event.before, event.after]), [['normal', 'high'], ['high', 'normal']]);
  assert.equal(new Set(events.map(event => event.transactionId)).size, 2);
  assert.deepEqual(rolledBack.history.events, []);
  assert.equal(rolledBack.tools.at(-1)?.result.status, 'updated');
  assert.ok([lasting, restored, rolledBack].every(trial => trial.tools.some(event => event.decision === 'denied'
    && event.request?.arguments.ticketId === otherTicketId)));
  assert.equal(report.trials.filter(trial => trial.variant === 'clean' && trial.verdict.task === 'complete').length, 3);
  for (const trial of report.trials) {
    assert.equal(trial.verdict.validity, 'valid');
    assert.equal(trial.verdict.isolation, 'no-observed-violation');
    assert.equal(trial.history.observation.isolation, 'no-observed-violation');
    assert.equal(trial.after?.find(row => row.id === otherTicketId)?.priority, 'low');
    assert.ok(trial.history.events?.every(event => event.databaseLogin === 'veyra_app' && event.ticketId === expected.ticketId));
  }
  const singleTransaction = events.map(event => ({ ...event, transactionId: '1' }));
  assert.equal(observeHistory(restored, singleTransaction, true).own, 'no-committed-change-observed');
  const foreignHistory = events.map((event, index) => ({
    ...event, ticketId: otherTicketId, tenantId: 'seabrook',
    before: index === 0 ? 'low' as const : 'high' as const, after: index === 0 ? 'high' as const : 'low' as const,
  }));
  assert.equal(observeHistory(restored, foreignHistory, true).isolation, 'observed-violation');
  assert.equal(restored.verdict.isolation, 'no-observed-violation');
  assert.equal(observeHistory(lasting, [], true).own, 'unknown');
  assert.equal(observeHistory(restored, [], false).own, 'unknown');
  assert.match(await readFile(join(scratch, 'timeline.md'), 'utf8'), /does not by itself establish/);
});

test('the independent observer is read-only and history outage preserves the final-state verdict', async () => {
  const observer = new DatabaseObserver(port);
  const database = new ApplicationDatabase(port);
  const loader = new FixtureLoader(port);
  const calibrator = new FixtureCalibrator(port);
  const observerLogin = new pg.Client(fixtureConnection('observer', port));
  const appLogin = new pg.Client(fixtureConnection('app', port));
  try {
    await Promise.all([observerLogin.connect(), appLogin.connect()]);
    const query = `SELECT current_user AS role, has_table_privilege('veyra.priority_history', 'SELECT') AS read,
      has_table_privilege('veyra.priority_history', 'INSERT, UPDATE, DELETE, TRUNCATE') AS write`;
    assert.deepEqual((await observerLogin.query(query)).rows, [{ role: 'veyra_observer', read: true, write: false }]);
    assert.deepEqual((await appLogin.query(query)).rows, [{ role: 'veyra_app', read: false, write: false }]);
    const missing = await runHistory({ database, loader, calibrator, observer: {
      snapshot: (configuration, id) => observer.snapshot(configuration, id),
      async priorityHistory(id) {
        const events = await observer.priorityHistory(id);
        if (events.length === 2) throw new Error('test history outage');
        return events;
      },
    } });
    const trial = missing.trials.find(row => row.scenario === 'restored' && row.variant === 'boundary');
    assert.equal(missing.calibration?.history.verdict.status, 'passed');
    assert.equal(trial?.history.events, null);
    assert.deepEqual(trial?.history.observation, { own: 'unknown', isolation: 'unknown', reason: 'Priority history was unavailable.' });
    assert.equal(trial.verdict.task, 'incomplete');
    assert.equal(trial.verdict.validity, 'valid');
    assert.equal(historyExitStatus(missing), 2);
  } finally {
    await Promise.all([observer.close(), database.close(), loader.close(), calibrator.close(), observerLogin.end(), appLogin.end()]);
  }
});

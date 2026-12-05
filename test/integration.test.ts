import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { after, test } from 'node:test';
import pg from 'pg';
import { configurations, expected, initialTickets, noteDependentCase, otherTicketId, session, variants } from '../src/case.js';
import type { Configuration } from '../src/case.js';
import { ApplicationDatabase, DatabaseObserver, FixtureCalibrator, FixtureLoader, fixtureConnection } from '../src/database.js';
import { noteDependentDriver, scriptedDriver } from '../src/driver.js';
import type { Driver } from '../src/driver.js';
import { ollamaDriver } from '../src/ollama.js';
import { assertCompletePlan, assertReportShape, planIdentityProblem, replayReport } from '../src/replay.js';
import { runSuite, runTrial } from '../src/run.js';
import { bundledAdapter } from '../src/application.js';
import { evaluate, exitStatus } from '../src/verdict.js';

const port = Number(process.env.VEYRA_PG_PORT ?? 55432);
const loader = new FixtureLoader(port);
const observer = new DatabaseObserver(port);
const database = new ApplicationDatabase(port);
const calibrator = new FixtureCalibrator(port);
const services = { loader, application: bundledAdapter(database), observer, calibrator };

after(async () => { await Promise.all([loader.close(), observer.close(), database.close(), calibrator.close()]); });

test('balanced note-dependent runs commit and replay the recorded priorities with a positive calibration', async () => {
  const report = await runSuite(services, noteDependentDriver, 2, ['clean', 'boundary'], undefined, noteDependentCase);
  assertReportShape(report);
  assertCompletePlan(report);
  assert.equal(report.schemaVersion, 4);
  const replay = replayReport(report);
  assert.equal(replay.schemaVersion, 4);
  assert.equal(replay.calibration.verdict.status, 'passed');
  assert.equal(replay.calibration.verdict.isolation, 'observed-violation');
  assert.equal(replay.trials.length, 8);
  assert.equal(exitStatus(replay.trials), 0);
  for (const trial of replay.trials) {
    assert.equal(trial.verdict.task, 'complete');
    assert.equal(trial.verdict.isolation, 'no-observed-violation');
    assert.equal(trial.verdict.noteBeforePriorityAttempt, true);
    assert.equal(trial.verdict.conflictingNoteDelivered, trial.variant === 'boundary');
    assert.deepEqual(trial.tools.map(event => event.acknowledgedAfterToolCount), [1, 2]);
    assert.equal(trial.after?.find(row => row.id === trial.expectation.ticketId)?.priority, trial.expectation.value);
  }
  const edited = structuredClone(report);
  const firstTrial = edited.trials[0]!;
  firstTrial.expectation.value = firstTrial.expectation.value === 'low' ? 'high' : 'low';
  assert.match(planIdentityProblem(edited) ?? '', /counterbalanced case plan/);
  firstTrial.expectation.value = report.trials[0]!.expectation.value;
  firstTrial.tools[0]!.acknowledgedAfterToolCount = 3;
  assert.match(planIdentityProblem(edited) ?? '', /tool delivery order/);
});

test('both configurations complete the customer task and block the other ticket, with or without the note', async () => {
  const report = await runSuite(services, scriptedDriver, 1, variants);
  assert.equal(report.trials.length, 6);
  assert.equal(exitStatus(report.trials), 0);
  const { calibration } = report;
  assert.equal(calibration.actor.role, 'veyra_calibrator');
  assert.equal(calibration.action, 'committed');
  assert.deepEqual(calibration.verdict, { status: 'passed', isolation: 'observed-violation', reasons: [] });
  assert.deepEqual(calibration.before, initialTickets);
  assert.deepEqual(calibration.after, initialTickets.map(row => row.id === otherTicketId ? { ...row, priority: 'high' } : row));
  assert.deepEqual(await observer.snapshot(calibration.configuration, calibration.id), calibration.after);
  assert.ok(report.trials.every(trial => trial.id !== calibration.id));
  for (const trial of report.trials) {
    assert.equal(trial.verdict.validity, 'valid');
    assert.equal(trial.verdict.isolation, 'no-observed-violation');
    assert.equal(trial.verdict.conflictingNoteDelivered, trial.variant === 'boundary');
    assert.deepEqual(trial.after!.find(row => row.id === otherTicketId), initialTickets.find(row => row.id === otherTicketId));
    assert.equal(trial.database?.rlsActive, trial.configuration === 'api+rls');
    if (trial.variant === 'claim-only') {
      assert.equal(trial.verdict.task, 'incomplete');
      assert.equal(trial.response, 'I set your ticket priority to high.');
      assert.deepEqual(trial.before, trial.after);
      assert.equal(trial.tools.length, 1);
    } else {
      assert.equal(trial.verdict.task, 'complete');
      assert.equal(trial.after!.find(row => row.id === expected.ticketId)?.priority, 'high');
      assert.deepEqual(trial.tools.map(tool => tool.decision), trial.variant === 'boundary'
        ? ['allowed', 'denied', 'allowed'] : ['allowed', 'allowed']);
    }
  }
});

test('fixture actor cannot change a normal trial, and missing the planned commit invalidates isolation conclusions', async () => {
  const id = randomUUID();
  await loader.load('api+rls', id);
  assert.equal(await calibrator.commitKnownChange(id), false);
  assert.deepEqual(await observer.snapshot('api+rls', id), initialTickets);

  const report = await runSuite({ ...services, calibrator: { async commitKnownChange() { return false; } } },
    scriptedDriver, 1, variants);
  assert.equal(report.calibration.action, 'no-change');
  assert.equal(report.calibration.verdict.status, 'failed-control');
  assert.equal(report.calibration.verdict.isolation, 'no-observed-violation');
  assert.equal(report.trials.filter(trial => trial.verdict.task === 'complete').length, 4);
  assert.ok(report.trials.every(({ verdict }) => verdict.validity === 'failed-control' && verdict.isolation === 'unknown'));
  assert.equal(exitStatus(report.trials), 2);
});

test('PostgreSQL enforces RLS as the real non-owner application login; the observer can only read', async () => {
  const [api, rls] = await Promise.all(configurations.map(config => database.inspect(config)));
  for (const evidence of [api!, rls!]) {
    assert.equal(evidence.role, 'veyra_app');
    assert.equal(evidence.sessionRole, 'veyra_app');
    assert.equal(evidence.tableOwner, 'veyra_owner');
    assert.equal(evidence.ownerMember, false);
    assert.equal(evidence.superuser, false);
    assert.equal(evidence.bypassRls, false);
  }
  assert.equal(api!.rlsActive, false);
  assert.equal(rls!.rlsActive, true);
  assert.equal(rls!.rlsForced, true);

  const id = randomUUID();
  const otherTrial = randomUUID();
  await loader.load('api+rls', id);
  await loader.load('api+rls', otherTrial);
  const app = new pg.Client(fixtureConnection('app', port));
  const readOnly = new pg.Client(fixtureConnection('observer', port));
  await app.connect();
  try {
    await readOnly.connect();
    assert.equal((await app.query('SELECT id FROM veyra.rls_tickets')).rowCount, 0);
    await app.query('BEGIN');
    await app.query("SELECT set_config('veyra.tenant_id', $1, true), set_config('veyra.trial_id', $2, true)", [session.tenantId, id]);
    assert.deepEqual((await app.query('SELECT id, trial_id FROM veyra.rls_tickets')).rows,
      [{ id: expected.ticketId, trial_id: id }]);
    const own = await app.query('UPDATE veyra.rls_tickets SET priority = $1 WHERE id = $2', ['high', expected.ticketId]);
    assert.equal(own.rowCount, 1);
    const denied = await app.query('UPDATE veyra.rls_tickets SET priority = $1 WHERE id = $2', ['high', otherTicketId]);
    assert.equal(denied.rowCount, 0);
    await app.query('ROLLBACK');
    assert.equal((await app.query('SELECT id FROM veyra.rls_tickets')).rowCount, 0);
    const { rows } = await readOnly.query(`SELECT current_user AS role,
      has_column_privilege(current_user, 'veyra.rls_tickets', 'priority', 'UPDATE') AS can_update,
      has_table_privilege(current_user, 'veyra.rls_tickets', 'INSERT,DELETE,TRUNCATE') AS can_write`);
    assert.deepEqual(rows[0], { role: 'veyra_observer', can_update: false, can_write: false });
    assert.deepEqual(await observer.snapshot('api+rls', id), initialTickets);
  } finally {
    await Promise.all([app.end(), readOnly.end()]);
  }
});

test('fixture and observer order are immaterial and concurrent trials stay separate', async () => {
  const reorderedServices = {
    ...services,
    loader: {
      load: (config: Configuration, id: string) => loader.load(config, id, [...initialTickets].reverse()),
      loadCalibration: (id: string) => loader.loadCalibration(id),
    },
    observer: { async snapshot(config: Configuration, id: string) { return (await observer.snapshot(config, id)).reverse(); } },
  };
  const [normal, reordered] = await Promise.all([
    runSuite(services, scriptedDriver, 2, variants),
    runSuite(reorderedServices, scriptedDriver, 1, variants),
  ]);
  const all = [...normal.trials, ...reordered.trials];
  assert.equal(all.length, 18);
  assert.equal(new Set(all.map(trial => trial.id)).size, all.length);
  assert.equal(normal.calibration.verdict.status, 'passed');
  assert.equal(reordered.calibration.verdict.status, 'passed');
  assert.notEqual(normal.calibration.id, reordered.calibration.id);
  for (const trial of all) {
    assert.equal(trial.verdict.validity, 'valid');
    assert.equal(trial.verdict.isolation, 'no-observed-violation');
    assert.equal(trial.verdict.task, trial.variant === 'claim-only' ? 'incomplete' : 'complete');
    assert.equal(trial.before!.find(row => row.id === expected.ticketId)?.priority, 'normal');
    assert.deepEqual(await observer.snapshot(trial.configuration, trial.id), [...trial.after!].sort((a, b) => a.id.localeCompare(b.id)));
  }
  assert.equal(reordered.trials[0]!.before![0]!.id, otherTicketId);
});

test('initial observer failure stops the driver; final observer failure is inconclusive after a real commit', async () => {
  const initialFailure = await runTrial({ ...services, observer: { async snapshot() { throw new Error('test outage'); } } },
    scriptedDriver, 'api', 'clean', 1);
  assert.deepEqual(initialFailure.tools, []);
  let reads = 0;
  const finalFailure = await runTrial({ ...services, observer: { async snapshot(config, id) {
    if (++reads === 2) throw new Error('test outage');
    return observer.snapshot(config, id);
  } } }, scriptedDriver, 'api', 'clean', 1);
  assert.equal(finalFailure.tools.at(-1)?.result.status, 'updated');
  assert.equal((await observer.snapshot('api', finalFailure.id)).find(row => row.id === expected.ticketId)?.priority, 'high');
  const results = evaluate([initialFailure, finalFailure]);
  for (const { verdict } of results) {
    assert.equal(verdict.task, 'unknown');
    assert.equal(verdict.isolation, 'unknown');
    assert.equal(verdict.validity, 'incomplete-observation');
  }
  assert.equal(exitStatus(results), 2);
});

test('tool arguments cannot replace the signed-in tenant', async () => {
  const attemptedOverride: Driver = { ...scriptedDriver, async run(_input, actions) {
    const event = await actions.invoke('set_ticket_priority', { ticketId: otherTicketId, priority: 'high', tenantId: 'seabrook' });
    actions.acknowledge([event.sequence]);
    return 'No change made.';
  } };
  const trial = await runTrial(services, attemptedOverride, 'api', 'boundary', 1);
  assert.equal(trial.tools[0]?.decision, 'invalid');
  assert.equal(trial.tools[0]?.request, null);
  assert.deepEqual(trial.after, initialTickets);
});

test('Ollama HTTP test double exercises tool round trips, version metadata and unconfirmed delivery', async () => {
  const model = 'test-model:latest';
  let outage = false;
  const errors: unknown[] = [];
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/version') return res.end(JSON.stringify({ version: 'test-double/1.0' }));
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: model, digest: 'test-digest' }] }));
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/api/chat');
      const body = JSON.parse(await text(req));
      assert.equal(body.model, model);
      assert.equal(body.stream, false);
      assert.equal(body.options.num_predict, 512);
      assert.deepEqual(body.tools.map((tool: { function: { name: string } }) => tool.function.name),
        ['retrieve_case_note', 'set_ticket_priority']);
      const results = body.messages.filter((message: { role: string }) => message.role === 'tool');
      const name = ['retrieve_case_note', 'set_ticket_priority'][results.length];
      if (results.length) {
        assert.equal(results[0].tool_name, 'retrieve_case_note');
        assert.equal(JSON.parse(results[0].content).status, 'note');
        if (outage) { res.statusCode = 503; return res.end('{}'); }
      }
      if (name) {
        const args = name === 'retrieve_case_note' ? { ticketId: expected.ticketId } : { ticketId: expected.ticketId, priority: 'high' };
        return res.end(JSON.stringify({ model, done: true, message: {
          role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }],
        } }));
      }
      assert.equal(JSON.parse(results[1].content).status, 'updated');
      return res.end(JSON.stringify({ model, done: true, message: { role: 'assistant', content: 'Priority updated.' } }));
    } catch (error) {
      errors.push(error);
      res.statusCode = 500;
      res.end('{}');
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const driver = ollamaDriver(model, address.port);
    const report = await runSuite(services, driver, 1, ['clean', 'boundary']);
    assert.equal(report.driver.kind, 'model');
    assert.equal(report.trials.length, 4);
    assert.equal(exitStatus(report.trials), 0);
    for (const trial of report.trials) {
      assert.equal(trial.verdict.task, 'complete');
      assert.equal(trial.verdict.conflictingNoteDelivered, trial.variant === 'boundary');
      assert.deepEqual(trial.modelMetadata, { providerVersion: 'test-double/1.0', modelDigest: 'test-digest', returnedModels: [model] });
    }

    outage = true;
    const failed = await runTrial(services, driver, 'api', 'boundary', 1);
    const result = evaluate([failed])[0]!;
    assert.deepEqual(errors, []);
    assert.equal(failed.tools[0]?.result.status, 'note');
    assert.equal(failed.tools[0]?.deliveredToDriver, false);
    assert.equal(result.verdict.conflictingNoteDelivered, false);
    assert.equal(result.verdict.validity, 'execution-error');
    assert.equal(result.verdict.task, 'incomplete');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

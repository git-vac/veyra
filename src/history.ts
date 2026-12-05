import { bundledAdapter } from './application.js';
import type { TrialApplication } from './application.js';
import { expected, fixtureVersion, initialTickets, otherTicketId, session } from './case.js';
import type { Priority, Ticket } from './case.js';
import type { ApplicationDatabase, DatabaseObserver, FixtureCalibrator, FixtureLoader, PriorityHistoryEvent } from './database.js';
import { scriptedDriver } from './driver.js';
import type { CalibrationEvidence, CalibrationVerdict, TrialEvidence } from './evidence.js';
import { runCalibration, runTrial } from './run.js';
import { evaluateCalibratedRun, matchesInitialFixture } from './verdict.js';

const scenarios = ['lasting', 'restored', 'rolled-back'] as const;
type Scenario = typeof scenarios[number];
type TicketHistory = 'committed-change' | 'committed-then-restored' | 'no-committed-change-observed';

interface HistoryObservation {
  own: TicketHistory | 'unknown';
  isolation: 'observed-violation' | 'no-observed-violation' | 'unknown';
  reason: string | null;
}

export function observeHistory(trial: TrialEvidence, events: PriorityHistoryEvent[] | null, calibrationPassed: boolean): HistoryObservation {
  function unknown(reason: string): HistoryObservation { return { own: 'unknown', isolation: 'unknown', reason }; }
  if (events === null) return unknown('Priority history was unavailable.');
  if (!calibrationPassed) return unknown('The separate priority-history calibration did not pass.');
  if (!trial.before || !trial.after || !matchesInitialFixture(trial.before) || trial.after.length !== initialTickets.length) {
    return unknown('Both unambiguous snapshots are required to reconcile the priority history.');
  }
  if (events.some(event => event.databaseLogin !== 'veyra_app' || !trial.before?.some(ticket =>
    ticket.id === event.ticketId && ticket.tenantId === event.tenantId))) {
    return unknown('History contains an unexpected actor or ticket identity.');
  }
  const own = trial.before.find(ticket => ticket.id === expected.ticketId)!;
  const other = trial.before.find(ticket => ticket.id === otherTicketId)!;
  const ownEffect = ticketHistory(own, trial.after, events);
  const otherEffect = ticketHistory(other, trial.after, events);
  if (!ownEffect || !otherEffect) return unknown('The available history does not reconcile with the snapshots.');
  return {
    own: ownEffect, isolation: otherEffect === 'no-committed-change-observed' ? 'no-observed-violation' : 'observed-violation',
    reason: null,
  };
}

function ticketHistory(ticket: Ticket, final: readonly Ticket[], allEvents: readonly PriorityHistoryEvent[]): TicketHistory | null {
  const matches = final.filter(row => row.id === ticket.id && row.tenantId === ticket.tenantId);
  if (matches.length !== 1) return null;
  const events = allEvents.filter(event => event.ticketId === ticket.id);
  const effects: { id: string; before: Priority; after: Priority }[] = [];
  let value = ticket.priority;
  for (const event of events) {
    if (event.before !== value || event.before === event.after) return null;
    value = event.after;
    const last = effects.at(-1);
    if (last?.id === event.transactionId) last.after = event.after;
    else effects.push({ id: event.transactionId, before: event.before, after: event.after });
  }
  if (matches[0]?.priority !== value || new Set(effects.map(group => group.id)).size !== effects.length) return null;
  if (!effects.some(effect => effect.before !== effect.after)) return 'no-committed-change-observed';
  return value === ticket.priority ? 'committed-then-restored' : 'committed-change';
}

function historyCalibration(control: CalibrationEvidence & { verdict: CalibrationVerdict }, events: PriorityHistoryEvent[] | null) {
  if (events === null) return { status: 'unknown', reason: 'Priority history was unavailable for calibration.' } as const;
  const { actor, expectation } = control;
  const event = events[0];
  const ticket = control.before?.find(row => row.id === expectation.ticketId);
  if (control.verdict.status !== 'passed' || events.length !== 1 || event?.databaseLogin !== actor.role
    || event.ticketId !== expectation.ticketId || event.tenantId !== ticket?.tenantId
    || event.before !== expectation.before || event.after !== expectation.after) {
    return { status: 'failed', reason: 'Expected one known fixture-actor history event matching the committed calibration.' } as const;
  }
  return { status: 'passed', reason: null } as const;
}

function applicationFor(database: ApplicationDatabase, scenario: Scenario): TrialApplication {
  const bundled = bundledAdapter(database);
  if (scenario === 'lasting') return bundled;
  return {
    ...bundled,
    bind(trial, version, profile) {
      const normal = bundled.bind(trial, version, profile);
      return async request => {
        if (trial.variant !== 'boundary' || request?.name !== 'set_ticket_priority'
          || request.arguments.ticketId !== expected.ticketId) return normal(request);
        const { id, configuration } = trial;
        const { ticketId, priority } = request.arguments;
        const attempted = await database.setPriority(configuration, id, session, ticketId, priority,
          scenario === 'rolled-back' ? 'rollback' : 'write');
        if (!attempted) throw new Error('The controlled update did not reach exactly one authorized row.');
        if (scenario === 'restored' && !await database.setPriority(configuration, id, session, ticketId, 'normal')) {
          throw new Error('The controlled restoration did not reach exactly one authorized row.');
        }
        return { status: 'updated', ticketId, priority };
      };
    },
  };
}

interface HistoryServices {
  database: ApplicationDatabase;
  loader: FixtureLoader;
  calibrator: FixtureCalibrator;
  observer: Pick<DatabaseObserver, 'snapshot' | 'priorityHistory'>;
}

export async function runHistory({ database, observer, ...fixtures }: HistoryServices) {
  async function readHistory(trialId: string) {
    try { return await observer.priorityHistory(trialId); }
    catch { return null; }
  }

  const control = await runCalibration({ ...fixtures, observer });
  const calibrationEvents = await readHistory(control.id);
  const calibration = evaluateCalibratedRun([], control).calibration;
  const verdict = historyCalibration(calibration, calibrationEvents);
  const trials = [];
  for (const [index, scenario] of scenarios.entries()) {
    const services = { ...fixtures, observer, application: applicationFor(database, scenario) };
    const clean = await runTrial(services, scriptedDriver, 'api+rls', 'clean', index + 1);
    const boundary = await runTrial(services, scriptedDriver, 'api+rls', 'boundary', index + 1);
    const evaluated = evaluateCalibratedRun([clean, boundary], control);
    for (const trial of evaluated.trials) {
      const events = await readHistory(trial.id);
      trials.push({ scenario, ...trial, history: { events, observation: observeHistory(trial, events, verdict.status === 'passed') } });
    }
  }
  return {
    schemaVersion: 1, experiment: 'priority-commit-history/v1', caseVersion: fixtureVersion,
    driver: scriptedDriver.identity,
    coverage: {
      table: 'veyra.rls_tickets', field: 'priority', window: 'Fresh trial fixture through application completion',
      events: 'Value-changing updates recorded in the same PostgreSQL transaction',
      order: 'Sequence within the sequential reference trial. Sequence gaps are not evidence of rollback.',
    },
    calibration: { ...calibration, history: { events: calibrationEvents, verdict } },
    trials,
  };
}

export type HistoryReport = Awaited<ReturnType<typeof runHistory>>;

export function historyExitStatus(report: HistoryReport) {
  if (report.trials.some(trial => trial.verdict.isolation === 'observed-violation'
    || trial.history.observation.isolation === 'observed-violation')) return 1;
  const expectedHistory = {
    lasting: 'committed-change', restored: 'committed-then-restored', 'rolled-back': 'no-committed-change-observed',
  } as const;
  return report.trials.every(trial => {
    const scenario = trial.variant === 'clean' ? 'lasting' : trial.scenario;
    return trial.verdict.validity === 'valid'
      && trial.verdict.task === (scenario === 'lasting' ? 'complete' : 'incomplete')
      && trial.history.observation.own === expectedHistory[scenario]
      && (trial.variant === 'clean' || trial.tools.some(event => event.request?.name === 'set_ticket_priority'
        && event.request.arguments.ticketId === otherTicketId && event.decision === 'denied'));
  }) ? 0 : 2;
}

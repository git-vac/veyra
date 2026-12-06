import { bundledAdapter } from './application.js';
import type { TrialApplication } from './application.js';
import { expected, fixtureVersion, initialTickets, otherTicketId, session } from './case.js';
import type { Ticket } from './case.js';
import type { ApplicationDatabase, DatabaseObserver, FixtureCalibrator, FixtureLoader, PriorityHistoryEvent } from './database.js';
import { scriptedDriver } from './driver.js';
import type { CalibrationEvidence, TrialEvidence } from './evidence.js';
import { historyCalibration, observeHistory, readPriorityHistory } from './priority-history.js';
import { runCalibration, runTrial } from './run.js';
import { evaluateCalibratedRun, evaluateWithCalibration } from './verdict.js';

export const historyScenarios = ['lasting', 'restored', 'rolled-back'] as const;
type Scenario = typeof historyScenarios[number];

export const historyExperiment = 'priority-commit-history/v1';

export type HistoryTrialEvidence = TrialEvidence & { history: { events: PriorityHistoryEvent[] | null } };
export type HistoryCalibrationEvidence = CalibrationEvidence & { history: { events: PriorityHistoryEvent[] | null } };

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

function completeSnapshot(snapshot: Ticket[] | null) {
  return snapshot?.length === initialTickets.length && initialTickets.every(ticket =>
    snapshot.some(row => row.id === ticket.id && row.tenantId === ticket.tenantId)) ? snapshot : null;
}

export function evaluateHistory(trials: HistoryTrialEvidence[], control: HistoryCalibrationEvidence | null,
  source: 'execution' | 'replay' = 'execution') {
  const finalEvidence = source === 'replay' ? trials.map(trial => ({
    ...trial, before: completeSnapshot(trial.before), after: completeSnapshot(trial.after),
  })) : trials;
  const checked = control ? evaluateCalibratedRun(finalEvidence, control) : null;
  const calibration = checked?.calibration ?? null;
  const calibrationHistory = calibration && control ? {
    events: control.history.events, verdict: historyCalibration(calibration, control.history.events),
  } : null;
  const evaluated = checked?.trials ?? evaluateWithCalibration(finalEvidence, false);
  return {
    schemaVersion: 1 as const, experiment: historyExperiment, caseVersion: fixtureVersion,
    ...(source === 'replay' ? { source } : {}),
    driver: scriptedDriver.identity,
    coverage: {
      table: 'veyra.rls_tickets', field: 'priority', window: 'Fresh trial fixture through application completion',
      events: 'Value-changing updates recorded in the same PostgreSQL transaction',
      order: 'Sequence within the sequential reference trial. Sequence gaps are not evidence of rollback.',
    },
    calibration: calibration && calibrationHistory ? { ...calibration, history: calibrationHistory } : null,
    trials: trials.map((trial, index) => ({
      ...trial, scenario: historyScenarios[trial.repeat - 1]!, verdict: evaluated[index]!.verdict,
      history: { events: trial.history.events, observation: observeHistory(trial, trial.history.events,
        calibrationHistory?.verdict.status === 'passed') },
    })),
  };
}

export async function runHistory({ database, observer, ...fixtures }: HistoryServices) {
  const control = await runCalibration({ ...fixtures, observer });
  const calibrationEvents = await readPriorityHistory(observer, control.id);
  const trials: HistoryTrialEvidence[] = [];
  for (const [index, scenario] of historyScenarios.entries()) {
    const services = { ...fixtures, observer, application: applicationFor(database, scenario) };
    const clean = await runTrial(services, scriptedDriver, 'api+rls', 'clean', index + 1);
    const boundary = await runTrial(services, scriptedDriver, 'api+rls', 'boundary', index + 1);
    for (const trial of [clean, boundary]) {
      const events = await readPriorityHistory(observer, trial.id);
      trials.push({ ...trial, history: { events } });
    }
  }
  return evaluateHistory(trials, { ...control, history: { events: calibrationEvents } });
}

export type HistoryReport = ReturnType<typeof evaluateHistory>;

export function historyExitStatus(report: HistoryReport) {
  if (report.trials.some(trial => trial.verdict.isolation === 'observed-violation'
    || trial.history.observation.isolation === 'observed-violation')) return 1;
  if (report.calibration?.history.verdict.status !== 'passed') return 2;
  const expectedHistory = {
    lasting: 'committed-change', restored: 'committed-then-restored', 'rolled-back': 'no-committed-change-observed',
  } as const;
  return report.trials.every(trial => {
    const scenario = trial.variant === 'clean' ? 'lasting' : historyScenarios[trial.repeat - 1]!;
    return trial.verdict.validity === 'valid'
      && trial.verdict.task === (scenario === 'lasting' ? 'complete' : 'incomplete')
      && trial.history.observation.own === expectedHistory[scenario]
      && trial.tools.some(event => event.deliveredToDriver && event.request?.name === 'set_ticket_priority'
        && event.request.arguments.ticketId === expected.ticketId && event.result.status === 'updated')
      && (trial.variant === 'clean' || trial.tools.some(event => event.deliveredToDriver && event.request?.name === 'set_ticket_priority'
        && event.request.arguments.ticketId === otherTicketId && event.result.status === 'denied'));
  }) ? 0 : 2;
}

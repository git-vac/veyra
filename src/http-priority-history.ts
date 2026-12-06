import type { DatabaseObserver, PriorityHistoryEvent } from './database.js';
import { httpApplicationPrefix, httpApplicationRole } from './database-evidence.js';
import type { RunReportV4 } from './evidence.js';
import { assertTransactionOrder, historyCalibration, observeHistory, readPriorityHistory } from './priority-history.js';
import type { HistoryObservation } from './priority-history.js';

type Events = PriorityHistoryEvent[] | null;
type TrialCapture = { trialId: string; events: Events };
interface HistoryCapture {
  calibration: { events: Events };
  trials: TrialCapture[];
}

export interface HttpPriorityHistory {
  version: 1;
  calibration: { events: Events; verdict: ReturnType<typeof historyCalibration> };
  trials: (TrialCapture & { observation: HistoryObservation })[];
}

export function evaluateHttpPriorityHistory(report: RunReportV4, captured: HistoryCapture): HttpPriorityHistory {
  if (!report.application.id.startsWith(httpApplicationPrefix)) throw new Error('Priority history requires an HTTP support application.');
  const covered = report.trials.filter(trial => trial.configuration === 'api+rls');
  const eligible = new Set(covered.map(trial => trial.id));
  const supplied = new Map(captured.trials.map(trial => [trial.trialId, trial.events]));
  if (supplied.size !== captured.trials.length || captured.trials.some(trial => !eligible.has(trial.trialId))) {
    throw new Error('Priority history contains duplicate or out-of-scope trial IDs.');
  }
  const calibration = { events: captured.calibration.events, verdict: historyCalibration(report.calibration, captured.calibration.events) };
  const records = covered.map(trial => ({ id: trial.id, history: { events: supplied.get(trial.id) ?? null } }));
  assertTransactionOrder([{ id: report.calibration.id, history: calibration }, ...records]);
  return {
    version: 1, calibration,
    trials: covered.map(trial => {
      const events = supplied.get(trial.id) ?? null;
      return { trialId: trial.id, events, observation: observeHistory(trial, events, calibration.verdict.status === 'passed', httpApplicationRole) };
    }),
  };
}

export async function collectHttpPriorityHistory(report: RunReportV4, observer: Pick<DatabaseObserver, 'priorityHistory'>) {
  const calibration = { events: await readPriorityHistory(observer, report.calibration.id) };
  const trials = [];
  for (const trial of report.trials.filter(row => row.configuration === 'api+rls')) {
    trials.push({ trialId: trial.id, events: await readPriorityHistory(observer, trial.id) });
  }
  return evaluateHttpPriorityHistory(report, { calibration, trials });
}

export function httpHistoryExitStatus(history: HttpPriorityHistory | undefined) {
  if (!history) return 0;
  if (history.trials.some(trial => trial.observation.isolation === 'observed-violation')) return 1;
  return history.calibration.verdict.status !== 'passed' || history.trials.some(trial => trial.observation.own === 'unknown') ? 2 : 0;
}

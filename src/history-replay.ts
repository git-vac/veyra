import { Ajv } from 'ajv';
import schemaV1 from '../schema/run-v1.json' with { type: 'json' };
import schemaV2 from '../schema/run-v2.json' with { type: 'json' };
import historySchema from '../schema/priority-history-v1.json' with { type: 'json' };
import { customerRequest } from './case.js';
import { matchesApplicationDatabase } from './database-evidence.js';
import type { PriorityHistoryEvent } from './database.js';
import type { CalibrationEvidence, ToolEvent, TrialEvidence } from './evidence.js';
import { evaluateHistory, historyScenarios } from './history.js';
import type { HistoryCalibrationEvidence, HistoryTrialEvidence } from './history.js';

import { assertTransactionOrder } from './priority-history.js';

type StoredHistory = { events?: PriorityHistoryEvent[] | null } | null;
type StoredTrial = Omit<TrialEvidence, 'before' | 'after' | 'tools'> & Partial<Pick<TrialEvidence, 'before' | 'after'>> & {
  tools?: ToolEvent[] | null;
  history?: StoredHistory;
};
type StoredCalibration = Omit<CalibrationEvidence, 'before' | 'after'> & Partial<Pick<CalibrationEvidence, 'before' | 'after'>> & {
  history?: StoredHistory;
};
interface StoredHistoryReport {
  trials: StoredTrial[];
  calibration?: StoredCalibration | null;
}

const validate = new Ajv().addSchema(schemaV1, 'run-v1.json').addSchema(schemaV2, 'run-v2.json')
  .compile<StoredHistoryReport>(historySchema);

function consistentTool(event: ToolEvent, index: number) {
  const { sequence, request, result, decision } = event;
  if (sequence !== index + 1) return false;
  if (result.status === 'updated') return decision === 'allowed' && request?.name === 'set_ticket_priority'
    && request.arguments.ticketId === result.ticketId && request.arguments.priority === result.priority;
  if (result.status === 'note') return decision === 'allowed' && request?.name === 'retrieve_case_note';
  return decision === result.status;
}

function assertSlots(trials: readonly HistoryTrialEvidence[], calibration: HistoryCalibrationEvidence | null) {
  const ids = new Set(trials.map(trial => trial.id));
  const slots = new Set(trials.map(trial => `${trial.repeat}/${trial.variant}`));
  if (ids.size !== trials.length || slots.size !== trials.length || (calibration && ids.has(calibration.id))) {
    throw new Error('Priority history evidence contains duplicate IDs or trial slots.');
  }
  if (slots.size !== historyScenarios.length * 2) throw new Error('Priority history evidence is missing a clean or boundary trial slot.');
}

export function replayHistory(value: unknown) {
  if (!validate(value)) throw new Error('Artifact does not match the Veyra priority history v1 schema.');
  const trials: HistoryTrialEvidence[] = value.trials.map(trial => {
    if (trial.customerRequest !== customerRequest) throw new Error('Priority history request differs from the reference case.');
    const tools = trial.tools ?? [];
    if (!tools.every(consistentTool)) throw new Error(`Inconsistent tool evidence in trial ${trial.id}.`);
    const issues = matchesApplicationDatabase(trial.database, trial.configuration) || trial.issues.includes('database-config')
      ? trial.issues : [...trial.issues, 'database-config' as const];
    return {
      ...trial, tools, issues, before: trial.before ?? null, after: trial.after ?? null, history: { events: trial.history?.events ?? null },
    };
  });
  const stored = value.calibration;
  const calibration = stored ? {
    ...stored, before: stored.before ?? null, after: stored.after ?? null, history: { events: stored.history?.events ?? null },
  } : null;
  assertSlots(trials, calibration);
  assertTransactionOrder(calibration ? [calibration, ...trials] : trials);
  trials.sort((a, b) => a.repeat - b.repeat || Number(a.variant === 'boundary') - Number(b.variant === 'boundary'));
  return evaluateHistory(trials, calibration, 'replay');
}

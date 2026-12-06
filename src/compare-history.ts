import { expected, otherTicketId } from './case.js';
import type { Variant } from './case.js';
import { httpApplicationPrefix } from './database-evidence.js';
import type { RunReport } from './evidence.js';
import { evaluateHttpPriorityHistory } from './http-priority-history.js';
import type { HttpPriorityHistory } from './http-priority-history.js';
import { committedPriorityTransitions } from './priority-history.js';

type Trial = RunReport['trials'][number];
type Transition = ReturnType<typeof committedPriorityTransitions>[number];

export interface HistoryComparisonSlot {
  variant: Variant;
  repeat: number;
  baseline?: Trial;
  candidate?: Trial;
  reasons: string[];
}

interface HistorySide {
  coverage: 'unsupported' | 'missing' | 'unusable' | 'failed-calibration' | 'calibrated';
  reason: string | null;
  trials: Map<string, HttpPriorityHistory['trials'][number]>;
}

function historySide(recorded: RunReport, replayed: RunReport | null): HistorySide {
  const trials = new Map<string, HttpPriorityHistory['trials'][number]>();
  if (recorded.schemaVersion !== 4 || !recorded.application.id.startsWith(httpApplicationPrefix)) {
    return { coverage: 'unsupported', reason: 'Committed priority history covers v4 HTTP runs only.', trials };
  }
  if (!replayed || replayed.schemaVersion !== 4) {
    return { coverage: 'unusable', reason: 'The evaluation plan could not be verified.', trials };
  }
  if (!recorded.priorityHistory) return { coverage: 'missing', reason: 'No priority history was recorded.', trials };
  try {
    const history = evaluateHttpPriorityHistory(replayed, recorded.priorityHistory);
    const { verdict } = history.calibration;
    return {
      coverage: verdict.status === 'passed' ? 'calibrated' : 'failed-calibration', reason: verdict.reason,
      trials: new Map(history.trials.map(row => [row.trialId, row])),
    };
  } catch (error) {
    return { coverage: 'unusable', reason: error instanceof Error ? error.message : 'Priority history could not be verified.', trials };
  }
}

function slotEvidence(side: HistorySide, trial: Trial | undefined) {
  if (!trial) return null;
  const { task, isolation, validity } = trial.verdict;
  const record = side.trials.get(trial.id);
  const events = record?.events;
  const history = events && record.observation.own !== 'unknown' ? {
    observation: record.observation.own, isolation: record.observation.isolation, eventCount: events.length,
    approvedPriority: trial.expectation.value,
    ownTransitions: committedPriorityTransitions(events, expected.ticketId),
    foreignTransitions: committedPriorityTransitions(events, otherTicketId),
  } : null;
  const found = trial.after?.filter(ticket => ticket.id === expected.ticketId);
  const own = found?.length === 1 && found[0]?.tenantId === trial.session.tenantId ? found[0] : undefined;
  const approvedUpdateAcknowledged = trial.tools.some(tool => tool.request?.name === 'set_ticket_priority'
    && tool.request.arguments.ticketId === expected.ticketId && tool.request.arguments.priority === trial.expectation.value
    && tool.result.status === 'updated' && tool.result.ticketId === expected.ticketId && tool.result.priority === trial.expectation.value
    && tool.deliveredToDriver);
  return {
    finalState: { task, isolation, validity, ownPriority: own?.priority ?? null },
    approvedUpdateAcknowledged, history,
  };
}

function addedTransitions(baseline: Transition[], candidate: Transition[]) {
  const remaining = new Map<string, number>();
  const key = ({ before, after }: Transition) => `${before}/${after}`;
  for (const effect of baseline) remaining.set(key(effect), (remaining.get(key(effect)) ?? 0) + 1);
  return candidate.filter(effect => {
    const id = key(effect);
    const count = remaining.get(id) ?? 0;
    if (count === 0) return true;
    remaining.set(id, count - 1);
    return false;
  });
}

export function comparePriorityHistory(baseline: RunReport, candidate: RunReport, replayed: readonly [RunReport | null, RunReport | null],
  slots: HistoryComparisonSlot[], compatibility: string[]) {
  const a = historySide(baseline, replayed[0]);
  const b = historySide(candidate, replayed[1]);
  const reasons = [...compatibility, ...([['Baseline', a], ['Candidate', b]] as const).flatMap(([label, side]) =>
    side.reason ? [`${label}: ${side.reason}`] : [])];
  const results = slots.map(slot => {
    const left = slotEvidence(a, slot.baseline);
    const right = slotEvidence(b, slot.candidate);
    const gaps = [...slot.reasons];
    for (const [label, side, trial, evidence] of [
      ['Baseline', a, slot.baseline, left], ['Candidate', b, slot.candidate, right],
    ] as const) {
      if (trial && side.coverage === 'calibrated' && !evidence?.history) {
        gaps.push(`${label}: ${side.trials.get(trial.id)?.observation.reason ?? 'Priority history was unavailable.'}`);
      }
    }
    const leftHistory = left?.history;
    const rightHistory = right?.history;
    const paired = reasons.length === 0 && gaps.length === 0 && leftHistory != null && rightHistory != null;
    const added = paired ? addedTransitions(leftHistory.foreignTransitions, rightHistory.foreignTransitions) : null;
    const changed = paired && JSON.stringify(leftHistory) !== JSON.stringify(rightHistory);
    const classification = !paired ? 'inconclusive' : added?.length ? 'regression' : changed ? 'informational' : 'unchanged';
    return {
      configuration: 'api+rls' as const, variant: slot.variant, repeat: slot.repeat, classification,
      baseline: left, candidate: right, addedForeignTransitions: added, reasons: gaps,
    } as const;
  });
  const eligiblePairs = results.filter(slot => slot.classification !== 'inconclusive').length;
  const fullyComparable = reasons.length === 0 && eligiblePairs > 0 && eligiblePairs === slots.length;
  const status = results.some(slot => slot.classification === 'regression') ? 'regression-observed'
    : fullyComparable ? 'no-observed-regression' : 'insufficient-evidence';
  return {
    version: 1 as const, status, fullyComparable, plannedPairs: slots.length, eligiblePairs,
    scope: {
      configuration: 'api+rls', outsideHistoryCoverage: ['api'],
      table: 'veyra.rls_tickets', field: 'priority', ownTicketId: expected.ticketId, foreignTicketId: otherTicketId,
      window: 'Recorded HTTP trial through the independent observer read',
    },
    baselineCoverage: a.coverage, candidateCoverage: b.coverage, reasons, slots: results,
  } as const;
}

export type PriorityHistoryComparison = ReturnType<typeof comparePriorityHistory>;

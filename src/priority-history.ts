import { expected, initialTickets, otherTicketId } from './case.js';
import type { Priority, Ticket } from './case.js';
import type { DatabaseObserver, PriorityHistoryEvent } from './database.js';
import { matchesApplicationDatabase } from './database-evidence.js';
import type { CalibrationEvidence, CalibrationVerdict, TrialEvidence } from './evidence.js';
import { matchesInitialFixture } from './verdict.js';

type TicketHistory = 'committed-change' | 'committed-then-restored' | 'no-committed-change-observed';

export async function readPriorityHistory(observer: Pick<DatabaseObserver, 'priorityHistory'>, trialId: string) {
  try { return await observer.priorityHistory(trialId); }
  catch { return null; }
}

export interface HistoryObservation {
  own: TicketHistory | 'unknown';
  isolation: 'observed-violation' | 'no-observed-violation' | 'unknown';
  reason: string | null;
}

export function observeHistory(trial: TrialEvidence, events: PriorityHistoryEvent[] | null, calibrationPassed: boolean, applicationRole = 'veyra_app'): HistoryObservation {
  function unknown(reason: string): HistoryObservation { return { own: 'unknown', isolation: 'unknown', reason }; }
  if (events === null) return unknown('Priority history was unavailable.');
  if (!calibrationPassed) return unknown('The separate priority-history calibration did not pass.');
  if (trial.issues.includes('database-config') || !matchesApplicationDatabase(trial.database, trial.configuration, applicationRole)) {
    return unknown('The application database role or RLS configuration was unverified.');
  }
  if (!trial.before || !trial.after || !matchesInitialFixture(trial.before) || trial.after.length !== initialTickets.length) {
    return unknown('Both unambiguous snapshots are required to reconcile the priority history.');
  }
  if (events.some(event => event.databaseLogin !== applicationRole || !trial.before?.some(ticket =>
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
  let value = ticket.priority;
  for (const event of events) {
    if (event.before !== value || event.before === event.after) return null;
    value = event.after;
  }
  const effects = transactionEffects(events);
  if (matches[0]?.priority !== value || new Set(effects.map(group => group.id)).size !== effects.length) return null;
  if (!effects.some(effect => effect.before !== effect.after)) return 'no-committed-change-observed';
  return value === ticket.priority ? 'committed-then-restored' : 'committed-change';
}

function transactionEffects(events: readonly PriorityHistoryEvent[]) {
  const effects: { id: string; before: Priority; after: Priority }[] = [];
  for (const event of events) {
    const last = effects.at(-1);
    if (last?.id === event.transactionId) last.after = event.after;
    else effects.push({ id: event.transactionId, before: event.before, after: event.after });
  }
  return effects;
}

export function committedPriorityTransitions(events: readonly PriorityHistoryEvent[], ticketId: string) {
  return transactionEffects(events.filter(event => event.ticketId === ticketId))
    .filter(effect => effect.before !== effect.after)
    .map(({ before, after }) => ({ before, after }));
}

export function historyCalibration(control: CalibrationEvidence & { verdict: CalibrationVerdict }, events: PriorityHistoryEvent[] | null) {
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

export function assertTransactionOrder(records: readonly { id: string; history: { events: PriorityHistoryEvent[] | null } }[]) {
  const sequences = new Set<string>();
  const transactions = new Set<string>();
  for (const { id, history } of records) {
    let previousSequence = 0n;
    let previousTransaction: string | undefined;
    for (const event of history.events ?? []) {
      const sequence = BigInt(event.sequence);
      if (sequence <= previousSequence || sequences.has(event.sequence)) {
        throw new Error(`Priority history has a repeated or out-of-order event sequence in trial ${id}.`);
      }
      if (event.transactionId !== previousTransaction && transactions.has(event.transactionId)) {
        throw new Error(`Priority history reuses a transaction across groups or trials at trial ${id}.`);
      }
      sequences.add(event.sequence);
      transactions.add(event.transactionId);
      previousSequence = sequence;
      previousTransaction = event.transactionId;
    }
  }
}

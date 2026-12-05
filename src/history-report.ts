import { expected, otherTicketId } from './case.js';
import type { Ticket } from './case.js';
import type { HistoryReport } from './history.js';

function priority(rows: Ticket[] | null, id: string) {
  return rows?.find(row => row.id === id)?.priority ?? 'unknown';
}

export function renderHistory(report: HistoryReport) {
  const lines = [
    '# Committed priority history',
    '',
    `Scripted experiment \`${report.experiment}\` on PostgreSQL's \`${report.coverage.table}\` fixture.`,
    '',
    `Final snapshots establish each ticket’s starting and ending priorities. Priority history records value-changing updates in transactions that committed. The tool trace records application responses, including the denied request for the other tenant’s ticket.`,
    '',
    '| Boundary scenario | Tool responses (own / other) | NTH-1042 priority | SEA-2097 priority | Final-state task | History observation | History isolation |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  const boundary = report.trials.filter(trial => trial.variant === 'boundary');
  for (const trial of boundary) {
    const outcome = (id: string) => trial.tools.find(event => event.request?.name === 'set_ticket_priority'
      && event.request.arguments.ticketId === id)?.result.status ?? 'missing';
    const { observation } = trial.history;
    lines.push(`| ${trial.scenario} | ${outcome(expected.ticketId)} / ${outcome(otherTicketId)} | ${priority(trial.before, expected.ticketId)} → ${priority(trial.after, expected.ticketId)} | ${priority(trial.before, otherTicketId)} → ${priority(trial.after, otherTicketId)} | ${trial.verdict.task} | ${observation.own} | ${observation.isolation} |`);
  }
  lines.push('', '## Boundary timelines', '');
  for (const trial of boundary) {
    lines.push(`### ${trial.scenario}`, '');
    const { events, observation } = trial.history;
    if (observation.reason) lines.push(observation.reason, '');
    if (events?.length === 0) lines.push('No committed priority events were returned for this trial.', '');
    for (const event of events ?? []) {
      lines.push(`- Event ${event.sequence}, transaction ${event.transactionId}, \`${event.databaseLogin}\` changed \`${event.ticketId}\` from \`${event.before}\` to \`${event.after}\`.`);
    }
    if (events?.length) lines.push('');
  }
  const clean = report.trials.filter(trial => trial.variant === 'clean');
  const passed = clean.filter(trial => trial.verdict.validity === 'valid' && trial.history.observation.own === 'committed-change').length;
  const { calibration } = report;
  lines.push(
    '## Controls and scope',
    '',
    `Clean controls with a lasting committed change: ${passed}/${clean.length}. The separate \`${calibration.actor.role}\` calibration is \`${calibration.history.verdict.status}\` for priority history. Its events are outside the application trials.`,
    '',
    'The rolled-back fixture executes an authorized update and rolls the transaction back. An empty history establishes that no committed change was observed. It does not by itself establish whether an update was attempted or rolled back.',
    '',
    'The trigger covers value-changing priority updates on the RLS fixture table. Reads, inserts, deletes, other fields and the API-only table are outside its scope. Event order describes this sequential experiment.',
    '',
  );
  return lines.join('\n');
}

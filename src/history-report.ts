import { expected, otherTicketId } from './case.js';
import type { Ticket } from './case.js';
import type { HistoryReport } from './history.js';

function priority(rows: Ticket[] | null, id: string) {
  const matches = rows?.filter(row => row.id === id);
  return matches?.length === 1 ? matches[0]!.priority : 'unknown';
}

export function renderHistory(report: HistoryReport) {
  const lines = [
    '# Committed priority history',
    '',
    `Scripted experiment \`${report.experiment}\` on PostgreSQL's \`${report.coverage.table}\` fixture.`,
    '',
    report.source === 'replay'
      ? 'Offline replay checks consistency of the supplied snapshots, priority history and tool responses. The file is unsigned and does not attest to the source or completeness of its evidence.'
      : 'Final snapshots record each ticket’s starting and ending priorities. The history contains value-changing updates in committed transactions. The tool trace records the application’s responses.',
    '',
    '| Planned boundary scenario | Recorded tool responses (own / other) | NTH-1042 priority | SEA-2097 priority | Final-state task | History observation | History isolation |',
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
    if (events?.length === 0) lines.push('The supplied list contains zero committed priority events.', '');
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
    `Clean controls with a lasting committed change: ${passed}/${clean.length}.`,
    calibration
      ? `The separate \`${calibration.actor.role}\` calibration is \`${calibration.history.verdict.status}\` for priority history. Its events are outside the application trials.`
      : 'The artifact contains no calibration. History observations are unknown.',
    '',
    'The reference plan labels one slot as rolled back. An empty history means the supplied list contains no committed change. It does not by itself establish whether records are missing, an update was attempted or a transaction rolled back.',
    '',
    'The trigger covers value-changing priority updates on the RLS fixture table. Reads, inserts, deletes, other fields and the API-only table are outside its scope. Event order describes this sequential experiment.',
    '',
  );
  return lines.join('\n');
}

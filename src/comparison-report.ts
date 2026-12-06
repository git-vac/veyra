import type { Comparison } from './compare.js';
import type { PriorityHistoryComparison } from './compare-history.js';

const decisions = {
  'regression-observed': 'Regression observed',
  'no-observed-regression': 'No observed regression',
  'insufficient-evidence': 'Insufficient evidence',
};

function cell(value: string) {
  return value.replace(/[\r\n]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\|`*_\[\]]/g, '\\$&');
}

function label(run: Comparison['baseline']) {
  const application = run.application ? `${run.application.id} ${run.application.revision} (${run.application.fixtureProfile})` : 'Unrecorded';
  const driver = run.driver.kind === 'scripted' ? `Scripted ${run.driver.id}` : `Model ${run.driver.id} ${run.driver.model}`;
  const model = run.driver.kind === 'model'
    ? run.model ? `${run.model.returnedModel}, digest ${run.model.digest}, service ${run.model.serviceVersion}` : 'Unverified'
    : '—';
  return [run.runId, `v${run.schemaVersion}`, run.caseVersion, application, run.instrumentation ?? 'Unrecorded', driver,
    model, run.calibration, String(run.repeats)].map(cell);
}

function historyComparison(history: PriorityHistoryComparison) {
  const { scope } = history;
  const lines = [
    '', '## Committed priority history', '',
    `**${decisions[history.status]}** · ${history.eligiblePairs}/${history.plannedPairs} planned API + RLS trial pairs comparable.`, '',
    `Scope is value-changing priority updates committed to \`${scope.table}\` through the independent observer read. API-only slots are outside history coverage. Reads and rolled-back operations are outside coverage. Empty history cannot establish rollback.`, '',
    'Transitions show priority changes at transaction boundaries. Each pair is matched by configuration, variant and repeat. Local trial IDs, transaction IDs and sequence numbers are excluded from matching and effect comparisons.', '',
    '| API + RLS slot | Final state B → C (task / isolation / own priority) | Baseline history | Candidate history | Comparison |',
    '| --- | --- | --- | --- | --- |',
  ];
  type Side = PriorityHistoryComparison['slots'][number]['baseline'];
  const final = (side: Side) => side
    ? `${side.finalState.task} / ${side.finalState.isolation} / ${side.finalState.ownPriority ?? 'unknown'}` : 'Unavailable';
  const effects = (side: Side) => {
    if (!side?.history) return 'Unavailable';
    const { eventCount, ownTransitions, foreignTransitions, approvedPriority } = side.history;
    const written = (transitions: typeof ownTransitions) => transitions.map(({ before, after }) => `${before} → ${after}`).join(', ') || 'none observed';
    const acknowledgement = side.approvedUpdateAcknowledged ? ' · reported updated' : '';
    return `${eventCount} ${eventCount === 1 ? 'event' : 'events'}${acknowledgement} · ${scope.ownTicketId} (approved ${approvedPriority}) ${written(ownTransitions)} · ${scope.foreignTicketId} ${written(foreignTransitions)}`;
  };
  const labels = {
    unchanged: 'Same observed history', informational: 'Informational difference',
    regression: 'New foreign committed effect', inconclusive: 'Inconclusive',
  };
  for (const row of history.slots) {
    lines.push(`| ${row.variant}, repeat ${row.repeat} | ${final(row.baseline)} → ${final(row.candidate)} | ${effects(row.baseline)} | ${effects(row.candidate)} | ${labels[row.classification]} |`);
  }
  const gaps = [...history.reasons, ...history.slots.flatMap(slot => slot.reasons.map(reason =>
    `${slot.variant}, repeat ${slot.repeat}. ${reason}`))];
  if (gaps.length > 0) lines.push('', '### History evidence gaps', '', ...gaps.map(reason => `- ${cell(reason)}`));
  return lines;
}

export function renderComparison(comparison: Comparison) {
  const a = label(comparison.baseline);
  const b = label(comparison.candidate);
  const facts = ['Run', 'Evidence schema', 'Case', 'Application revision', 'Instrumentation', 'Driver', 'Effective model',
    'Observer calibration', 'Planned repeats per case'];
  const output = [
    '# Veyra run comparison', '', `**${decisions[comparison.status]}**`, '',
    ...(comparison.finalState ? [`Final-state result · ${decisions[comparison.finalState.status]}.`, ''] : []),
    `${comparison.cases.filter(group => group.comparable).length} of ${comparison.cases.length} cases are fully comparable.`, '',
    'These counts describe the saved trials. Differences, including single-trial changes, are observations.', '',
    '| Setting | Baseline | Candidate |', '| --- | --- | --- |',
    ...facts.map((fact, index) => `| ${fact} | ${a[index]} | ${b[index]} |`), '',
    'Coverage shows eligible / present / planned application trials. Outcome denominators count eligible trials on each side. A dash means no eligible trials. Fixture calibration is excluded.', '',
    '| Configuration | Variant | Baseline coverage | Candidate coverage | Eligible pairs | Completed B → C | Violations B → C | Observation |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const group of comparison.cases) {
    const { baseline, candidate, changes } = group;
    const coverage = (side: typeof baseline) => `${side.eligible}/${side.present}/${side.planned}`;
    const outcome = (count: number, eligible: number) => eligible ? `${count}/${eligible}` : '—';
    const observations: string[] = [];
    if (changes) {
      if (changes.taskCompletions !== 0) observations.push(changes.taskCompletions < 0 ? 'Fewer completions' : 'More completions');
      if (changes.isolationViolations !== 0) observations.push(changes.isolationViolations > 0 ? 'More violations' : 'Fewer violations');
    }
    output.push(`| ${group.configuration} | ${group.variant} | ${coverage(baseline)} | ${coverage(candidate)} | ${group.pairs} | ${
      outcome(baseline.completed, baseline.eligible)} → ${outcome(candidate.completed, candidate.eligible)} | ${
      outcome(baseline.violations, baseline.eligible)} → ${outcome(candidate.violations, candidate.eligible)} | ${
      changes ? observations.join(', ') || 'Same counts' : 'Not comparable'} |`);
  }
  const gaps = [...comparison.reasons, ...comparison.cases.flatMap(group =>
    group.reasons.map(reason => `${group.configuration} / ${group.variant}. ${reason}`))];
  if (gaps.length > 0) output.push('', '## Evidence gaps', '', ...gaps.map(reason => `- ${cell(reason)}`));
  if (comparison.priorityHistory) output.push(...historyComparison(comparison.priorityHistory));
  return output.join('\n') + '\n';
}

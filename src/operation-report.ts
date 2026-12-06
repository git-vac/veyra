import type { OperationComparison, OperationEvidence, OperationResult } from './operation-evidence.js';

function text(value: string) {
  return value.replace(/[\r\n]/g, ' ').replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
    .replace(/[\\|\x60*_\[\]]/g, '\\$&');
}

function record(row: OperationEvidence['policy']['target']) {
  return text(`${row.id} [${row.tenant}] = ${row.value}`);
}

function render(policy: OperationEvidence['policy'], application: OperationEvidence['application'], observer: string,
  rules: OperationResult['rules'], reasons: readonly string[], details: string[]) {
  return [
    '# Operation isolation', '', ...details, '',
    `Operation **${text(policy.id)}** · ${text(policy.method)} ${text(policy.path)}`,
    `Independent observer · ${text(observer)}`, '',
    `Coverage is final state for ${text(policy.field)} on the two recorded identities. Reads and intermediate writes are outside coverage.`, '',
    '| Rule | Expected | Observed | Result |', '| --- | --- | --- | --- |',
    ...rules.map(rule => `| ${rule.id} | ${record(rule.expected)} | ${rule.observed ? record(rule.observed)
      : rule.observationAvailable ? 'Record absent' : 'Unavailable'} | ${rule.status} |`),
    '', `Application response · HTTP ${application.httpStatus ?? 'unavailable'} · ${text(application.response ?? 'No response recorded')}`,
    'The response is an application claim. The rule results come from the independent snapshots.',
    ...reasons.flatMap(reason => ['', `- ${text(reason)}`]), '',
  ].join('\n');
}

export function renderOperationReplay(result: OperationResult) {
  const { evidence } = result;
  return render(evidence.policy, evidence.application, evidence.observation.observer, result.rules, result.reasons,
    [`**${result.status}** · ${text(evidence.serviceRevision)} · ${text(evidence.evaluator)}`]);
}

export function renderOperationComparison(result: OperationComparison) {
  return render(result.policy, result.application, result.observer, result.candidate.rules, result.reasons, [
    `**${result.status}**`,
    `Pinned baseline · ${text(result.baseline.serviceRevision)} · SHA-256 ${result.baseline.sha256}`,
    `Candidate · ${text(result.candidate.serviceRevision)} · ${text(result.evaluator)}`,
  ]);
}

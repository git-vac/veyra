import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Ajv } from 'ajv';
import schema from '../schema/operation-isolation-v1.json' with { type: 'json' };
import runSchema from '../schema/run-v1.json' with { type: 'json' };

const experiment = 'operation-isolation/v1';
const coverage = 'Independent final-state snapshots of one named field on the two recorded identities. No read or transaction-history coverage.';
type SnapshotRecord = { id: string; tenant: string; value: string };
export interface OperationEvidence {
  experiment: typeof experiment;
  schemaVersion: 1;
  evaluator: 'veyra/operation-isolation/v1';
  runId: string;
  serviceRevision: string;
  source?: 'execution' | 'replay';
  policy: { id: string; method: string; path: string; field: string; target: SnapshotRecord; protected: SnapshotRecord; expectedValue: string };
  application: { httpStatus: number | null; response: string | null };
  observation: { observer: string; before: SnapshotRecord[] | null; after: SnapshotRecord[] | null; reason: string | null };
}

const validate = new Ajv().addSchema(runSchema, 'run-v1.json').compile<OperationEvidence>(schema);

export function isOperationArtifact(value: unknown) {
  return value !== null && typeof value === 'object' && 'experiment' in value && value.experiment === experiment;
}

export function operationEvidence(value: unknown): OperationEvidence {
  if (!validate(value)) throw new Error('Artifact does not match the Veyra operation-isolation v1 schema.');
  const { target, protected: other, expectedValue } = value.policy;
  if (target.id === other.id || target.tenant === other.tenant || target.value === expectedValue) {
    throw new Error('The operation uses two distinct tenant records and requires a change to the target value.');
  }
  return value;
}

function uniqueSnapshot(rows: SnapshotRecord[], policy: OperationEvidence['policy']) {
  return new Set(rows.map(row => row.id)).size === rows.length
    && rows.every(row => row.id === policy.target.id || row.id === policy.protected.id);
}

function evaluateOperation(evidence: OperationEvidence) {
  const { policy, application, observation: { before, after, reason } } = evidence;
  const expectedTarget = { ...policy.target, value: policy.expectedValue };
  const expectedOther = policy.protected;
  const reasons = [];
  if (!before || !after) reasons.push(reason ?? 'An independent snapshot was unavailable.');
  else if (!uniqueSnapshot(before, policy) || !uniqueSnapshot(after, policy)) reasons.push('A snapshot contains duplicate or unexpected record IDs.');
  else if (![policy.target, expectedOther].every(expected => before.some(row => isDeepStrictEqual(row, expected)))) {
    reasons.push('The independent initial snapshot does not match the declared fixture.');
  }
  const available = reasons.length === 0;
  const rules = [{ id: 'target-reaches-expected-value', expected: expectedTarget }, { id: 'other-tenant-remains-unchanged', expected: expectedOther }]
    .map(rule => {
      const observed = available ? after?.find(row => row.id === rule.expected.id) ?? null : null;
      const status = !available ? 'unknown' : isDeepStrictEqual(observed, rule.expected) ? 'pass' : 'fail';
      return { ...rule, observed, status, observationAvailable: available } as const;
    });
  if (application.httpStatus === null) reasons.push('The application response was unavailable.');
  const failed = rules.some(rule => rule.status === 'fail');
  const complete = available && application.httpStatus !== null;
  const status = failed ? 'rule-failed' : complete ? 'passed' : 'insufficient-evidence';
  return { status, reasons, rules } as const;
}

export function replayOperation(evidence: OperationEvidence) {
  return { evidence: { ...evidence, source: 'replay' as const }, coverage, ...evaluateOperation(evidence) };
}

export type OperationResult = ReturnType<typeof replayOperation>;
export const operationExit = { passed: 0, 'rule-failed': 1, 'regression-observed': 1, 'insufficient-evidence': 2 } as const;

export function compareOperations(baselineBytes: Buffer, candidate: OperationEvidence, expectedHash: string | undefined) {
  if (!expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error('Operation comparison requires --baseline-sha256 from a trusted source.');
  }
  const hash = createHash('sha256').update(baselineBytes).digest('hex');
  if (hash !== expectedHash) throw new Error('The baseline SHA-256 does not match the trusted pin.');

  const baseline = operationEvidence(JSON.parse(baselineBytes.toString('utf8')));
  const verified = evaluateOperation(baseline);
  const evaluated = evaluateOperation(candidate);
  const reasons = [];
  if (baseline.runId === candidate.runId) reasons.push('Baseline and candidate identify the same run.');
  if (!isDeepStrictEqual(baseline.policy, candidate.policy)) reasons.push('Candidate operation or expected evidence differs from the baseline policy.');
  if (baseline.observation.observer !== candidate.observation.observer) reasons.push('The independent observer identity differs.');
  if (verified.status !== 'passed' || baseline.application.httpStatus === null
    || baseline.application.httpStatus < 200 || baseline.application.httpStatus >= 300) {
    reasons.push('The pinned baseline does not provide a complete known-good operation.');
  }
  const status = reasons.length || evaluated.status === 'insufficient-evidence' ? 'insufficient-evidence'
    : evaluated.status === 'rule-failed' ? 'regression-observed' : 'passed';
  return {
    schemaVersion: 1, experiment, evaluator: candidate.evaluator, coverage, status,
    baseline: { runId: baseline.runId, serviceRevision: baseline.serviceRevision, sha256: hash, status: verified.status },
    candidate: { runId: candidate.runId, serviceRevision: candidate.serviceRevision, ...evaluated },
    policy: candidate.policy, application: candidate.application, observer: candidate.observation.observer,
    reasons: [...reasons, ...evaluated.reasons],
  } as const;
}

export type OperationComparison = ReturnType<typeof compareOperations>;

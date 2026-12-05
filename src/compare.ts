import { configurations, variants } from './case.js';
import type { Configuration, Variant } from './case.js';
import { httpApplicationPrefix, httpApplicationRole, matchesApplicationDatabase } from './database-evidence.js';
import type { RunReport } from './evidence.js';
import { planIdentityProblem, plannedVariants, replayReport } from './replay.js';

type Trial = RunReport['trials'][number];
type Side = 'Baseline' | 'Candidate';

interface ModelIdentity {
  digest: string;
  serviceVersion: string;
  returnedModel: string;
}

function modelIdentity(report: RunReport): ModelIdentity | null {
  if (report.driver.kind !== 'model') return null;
  let identity: ModelIdentity | null = null;
  for (const { modelMetadata: metadata } of report.trials) {
    const returnedModel = metadata?.returnedModels[0];
    if (!metadata?.modelDigest?.trim() || !metadata.providerVersion?.trim()
      || metadata.returnedModels.length !== 1 || !returnedModel?.trim()) return null;
    const trialIdentity = { digest: metadata.modelDigest, serviceVersion: metadata.providerVersion, returnedModel };
    if (identity && JSON.stringify(identity) !== JSON.stringify(trialIdentity)) return null;
    identity = trialIdentity;
  }
  return identity;
}

function prepare(recorded: RunReport, side: Side) {
  const identityProblem = planIdentityProblem(recorded);
  const report = identityProblem ? null : replayReport(recorded);
  const calibration = report === null ? 'unusable' : report.schemaVersion === 1 ? 'unrecorded' : report.calibration.verdict.status;
  const model = modelIdentity(recorded);
  const summary = {
    runId: recorded.runId, caseVersion: recorded.caseVersion, schemaVersion: recorded.schemaVersion,
    application: 'application' in recorded ? recorded.application : null,
    instrumentation: 'instrumentation' in recorded ? recorded.instrumentation : null,
    driver: recorded.driver, model, calibration, repeats: recorded.repeatsPerCase,
  };
  const reasons = [];
  if (identityProblem) reasons.push(`${side} evidence is unusable. ${identityProblem}`);
  if (calibration === 'unrecorded') reasons.push(`${side} v1 evidence lacks observer calibration.`);
  if (report && report.schemaVersion !== 1 && calibration !== 'passed') {
    reasons.push(`${side} observer calibration did not pass. ${report.calibration.verdict.reasons.join(' ')}`.trim());
  }
  if (recorded.driver.kind === 'model' && model === null) {
    reasons.push(`${side} model digest, service version or returned model is missing or inconsistent.`);
  }
  return { recorded, report, side, summary, reasons };
}

type Prepared = ReturnType<typeof prepare>;

function compatibility(baseline: Prepared, candidate: Prepared) {
  const a = baseline.recorded;
  const b = candidate.recorded;
  const reasons = [...baseline.reasons, ...candidate.reasons];
  if (a.runId === b.runId) reasons.push('The artifacts identify the same run.');
  if (a.caseVersion !== b.caseVersion) reasons.push('Case versions differ.');
  if (a.schemaVersion !== b.schemaVersion) reasons.push('Run schema versions differ.');
  if ('application' in a && 'application' in b) {
    if (a.application.id !== b.application.id) reasons.push('Application identities differ.');
    if (a.instrumentation !== b.instrumentation) reasons.push('Instrumentation versions differ.');
  }
  if (a.driver.kind !== b.driver.kind || a.driver.id !== b.driver.id) reasons.push('Driver kinds or adapter versions differ.');
  if (a.driver.kind === 'model' && b.driver.kind === 'model'
    && (a.driver.model !== b.driver.model || JSON.stringify(baseline.summary.model) !== JSON.stringify(candidate.summary.model))) {
    reasons.push('Requested or effective model identities differ.');
  }
  if (a.repeatsPerCase !== b.repeatsPerCase) reasons.push(`Planned repeats differ (${a.repeatsPerCase} vs ${b.repeatsPerCase}).`);
  if (a.limits.maxToolCalls !== b.limits.maxToolCalls || a.limits.maxModelTurns !== b.limits.maxModelTurns
    || a.limits.modelTimeoutMs !== b.limits.modelTimeoutMs || a.limits.maxOutputTokens !== b.limits.maxOutputTokens) {
    reasons.push('Recorded execution limits differ.');
  }
  return reasons;
}

function databaseSettings(trial: Trial, applicationId: string | undefined) {
  const expectedRole = applicationId?.startsWith(httpApplicationPrefix) ? httpApplicationRole : undefined;
  return matchesApplicationDatabase(trial.database, trial.configuration, expectedRole) ? trial.database.serverVersion : null;
}

function cohort(run: Prepared, configuration: Configuration, variant: Variant) {
  const planned = plannedVariants(run.recorded.driver, run.recorded.caseVersion).includes(variant) ? run.recorded.repeatsPerCase : 0;
  const rows = (run.report ?? run.recorded).trials.filter(trial => trial.configuration === configuration && trial.variant === variant);
  const slots = new Map(rows.map(trial => [trial.repeat, trial]));
  const eligible = new Map<number, string>();
  const reasons: string[] = [];
  let completed = 0;
  let violations = 0;
  for (let repeat = 1; repeat <= planned; repeat++) {
    const trial = slots.get(repeat);
    const label = `${run.side} repeat ${repeat}`;
    if (!trial) {
      reasons.push(`${label} is missing.`);
      continue;
    }
    if (!run.report || run.summary.calibration !== 'passed') continue;
    const { verdict } = trial;
    if (verdict.validity !== 'valid' || verdict.task === 'unknown' || verdict.isolation === 'unknown') {
      reasons.push(`${label} is ${verdict.validity}. ${verdict.reasons.join(' ')}`.trim());
      continue;
    }
    const applicationId = run.summary.application?.id;
    const server = databaseSettings(trial, applicationId);
    const clean = variant === 'clean' ? trial : run.report.trials.find(other => other.configuration === configuration
      && other.repeat === repeat && other.variant === 'clean');
    if (!server || !clean || clean.verdict.validity !== 'valid' || databaseSettings(clean, applicationId) !== server) {
      reasons.push(`${label} lacks matching verified database and clean-control settings.`);
      continue;
    }
    eligible.set(repeat, server);
    if (verdict.task === 'complete') completed++;
    if (verdict.isolation === 'observed-violation') violations++;
  }
  return { counts: { planned, present: rows.length, eligible: eligible.size, completed, violations }, eligible, reasons };
}

function compareCase(baseline: Prepared, candidate: Prepared, configuration: Configuration, variant: Variant, compatible: boolean) {
  const a = cohort(baseline, configuration, variant);
  const b = cohort(candidate, configuration, variant);
  const reasons = [...a.reasons, ...b.reasons];
  let pairs = 0;
  if (compatible) {
    for (const [repeat, server] of a.eligible) {
      const peer = b.eligible.get(repeat);
      if (peer === undefined) continue;
      if (peer === server) pairs++;
      else reasons.push(`PostgreSQL versions differ for repeat ${repeat}.`);
    }
  }
  const comparable = pairs > 0 && pairs === a.counts.planned && pairs === b.counts.planned;
  const changes = comparable ? {
    taskCompletions: b.counts.completed - a.counts.completed,
    isolationViolations: b.counts.violations - a.counts.violations,
  } : null;
  return {
    configuration, variant, baseline: a.counts, candidate: b.counts, pairs, comparable, changes, reasons,
    regression: !!changes && (changes.taskCompletions < 0 || changes.isolationViolations > 0),
  };
}

export function compareRuns(baselineArtifact: RunReport, candidateArtifact: RunReport) {
  const baseline = prepare(baselineArtifact, 'Baseline');
  const candidate = prepare(candidateArtifact, 'Candidate');
  const reasons = compatibility(baseline, candidate);
  const wanted = new Set([...plannedVariants(baselineArtifact.driver, baselineArtifact.caseVersion),
    ...plannedVariants(candidateArtifact.driver, candidateArtifact.caseVersion)]);
  const cases = configurations.flatMap(configuration => variants.filter(variant => wanted.has(variant))
    .map(variant => compareCase(baseline, candidate, configuration, variant, reasons.length === 0)));
  const fullyComparable = reasons.length === 0 && cases.every(group => group.comparable);
  const status: keyof typeof compareExitStatus = cases.some(group => group.regression) ? 'regression-observed'
    : fullyComparable ? 'no-observed-regression' : 'insufficient-evidence';
  return { schemaVersion: 1, baseline: baseline.summary, candidate: candidate.summary, status, fullyComparable, reasons, cases };
}

export type Comparison = ReturnType<typeof compareRuns>;

export const compareExitStatus = { 'no-observed-regression': 0, 'regression-observed': 1, 'insufficient-evidence': 2 } as const;

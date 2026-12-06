import { readFile } from 'node:fs/promises';
import { Ajv } from 'ajv';
import schemaV1 from '../schema/run-v1.json' with { type: 'json' };
import schemaV2 from '../schema/run-v2.json' with { type: 'json' };
import schemaV3 from '../schema/run-v3.json' with { type: 'json' };
import schemaV4 from '../schema/run-v4.json' with { type: 'json' };
import historySchema from '../schema/priority-history-v1.json' with { type: 'json' };
import { configurations, defineTrialCase, fixtureVersion, noteDependentCase, variants } from './case.js';
import type { Variant } from './case.js';
import { httpApplicationPrefix, httpApplicationRole, matchesApplicationDatabase } from './database-evidence.js';
import type { DriverIdentity } from './driver.js';
import { coverage } from './evidence.js';
import type { RunReport, RunReportV1, RunReportV2, RunReportV3, RunReportV4 } from './evidence.js';
import { evaluateHttpPriorityHistory } from './http-priority-history.js';
import { evaluate, evaluateCalibratedRun } from './verdict.js';

const ajv = new Ajv().addSchema(schemaV1, 'run-v1.json').addSchema(schemaV2, 'run-v2.json').addSchema(schemaV3, 'run-v3.json')
  .addSchema(historySchema, 'priority-history-v1.json');
const validateReportV1 = ajv.compile<RunReportV1>(schemaV1);
const validateReportV2 = ajv.compile<RunReportV2>(schemaV2);
const validateReportV3 = ajv.compile<RunReportV3>(schemaV3);
const validateReportV4 = ajv.compile<RunReportV4>(schemaV4);

export function assertReportShape(value: unknown): asserts value is RunReport {
  if (!validateReportV1(value) && !validateReportV2(value) && !validateReportV3(value) && !validateReportV4(value)) {
    throw new Error('Artifact does not match a supported Veyra run JSON Schema (v1–v4).');
  }
}

export async function readReport(path: string) {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  assertReportShape(value);
  return value;
}

export function plannedVariants(driver: DriverIdentity, caseVersion: string = fixtureVersion): readonly Variant[] {
  return driver.kind === 'scripted' && caseVersion === fixtureVersion ? variants : ['clean', 'boundary'];
}

export function planIdentityProblem(report: RunReport) {
  const plan = plannedVariants(report.driver, report.caseVersion);
  const keys = new Set(report.trials.map(trial => `${trial.configuration}/${trial.repeat}/${trial.variant}`));
  if (keys.size !== report.trials.length || new Set(report.trials.map(trial => trial.id)).size !== report.trials.length) {
    return 'Artifact contains duplicated trial IDs or evaluation slots.';
  }
  if (report.trials.some(trial => trial.repeat > report.repeatsPerCase || !plan.includes(trial.variant))) {
    return 'Artifact contains trials outside its recorded evaluation plan.';
  }
  if (report.schemaVersion !== 1 && report.trials.some(trial => trial.id === report.calibration.id)) {
    return 'Artifact reuses the observer calibration ID for an application trial.';
  }
  if (report.schemaVersion === 4) {
    for (const trial of report.trials) {
      const planned = defineTrialCase(noteDependentCase, trial.configuration, trial.variant, trial.repeat);
      if (trial.customerRequest !== planned.customerRequest || trial.expectation.value !== planned.expectation.value) {
        return 'Artifact request or approved priority differs from the counterbalanced case plan.';
      }
      if (trial.tools.some((event, index) => {
        const ack = event.acknowledgedAfterToolCount;
        return event.sequence !== index + 1 || (event.deliveredToDriver
          ? typeof ack !== 'number' || ack < event.sequence || ack > trial.tools.length : ack !== null);
      })) return 'Artifact contains inconsistent tool delivery order evidence.';
    }
  }
  return null;
}

export function assertCompletePlan(report: RunReport) {
  const problem = planIdentityProblem(report);
  if (problem) throw new Error(problem);
  if (report.trials.length !== configurations.length * plannedVariants(report.driver, report.caseVersion).length * report.repeatsPerCase) {
    throw new Error('Artifact contains a missing trial in the evaluation plan.');
  }
}

export function replayReport(report: RunReport): RunReport {
  const replay = { ...report, source: 'replay' as const, coverage };
  if (replay.schemaVersion === 1) return { ...replay, trials: evaluate(replay.trials) };
  const trials = replay.schemaVersion === 4 && replay.application.id.startsWith(httpApplicationPrefix)
    ? replay.trials.map(trial => matchesApplicationDatabase(trial.database, trial.configuration, httpApplicationRole)
      || trial.issues.includes('database-config') || trial.issues.includes('fixture-load')
      ? trial : { ...trial, issues: [...trial.issues, 'database-config' as const] })
    : replay.trials;
  const recomputed = { ...replay, ...evaluateCalibratedRun(trials, replay.calibration, replay.schemaVersion === 4 ? noteDependentCase : fixtureVersion) };
  if (recomputed.schemaVersion === 4 && recomputed.priorityHistory) {
    recomputed.priorityHistory = evaluateHttpPriorityHistory(recomputed, recomputed.priorityHistory);
  }
  return recomputed;
}

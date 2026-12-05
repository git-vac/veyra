import { readFile } from 'node:fs/promises';
import { Ajv } from 'ajv';
import schemaV1 from '../schema/run-v1.json' with { type: 'json' };
import schemaV2 from '../schema/run-v2.json' with { type: 'json' };
import schemaV3 from '../schema/run-v3.json' with { type: 'json' };
import { configurations, variants } from './case.js';
import type { Variant } from './case.js';
import type { DriverIdentity } from './driver.js';
import { coverage } from './evidence.js';
import type { RunReport, RunReportV1, RunReportV2, RunReportV3 } from './evidence.js';
import { evaluate, evaluateCalibratedRun } from './verdict.js';

const ajv = new Ajv().addSchema(schemaV1, 'run-v1.json').addSchema(schemaV2, 'run-v2.json');
const validateReportV1 = ajv.compile<RunReportV1>(schemaV1);
const validateReportV2 = ajv.compile<RunReportV2>(schemaV2);
const validateReportV3 = ajv.compile<RunReportV3>(schemaV3);

export function assertReportShape(value: unknown): asserts value is RunReport {
  if (!validateReportV1(value) && !validateReportV2(value) && !validateReportV3(value)) {
    throw new Error('Artifact does not match a supported Veyra run JSON Schema (v1, v2 or v3).');
  }
}

export async function readReport(path: string) {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  assertReportShape(value);
  return value;
}

export function plannedVariants(driver: DriverIdentity): readonly Variant[] {
  return driver.kind === 'scripted' ? variants : ['clean', 'boundary'];
}

export function planIdentityProblem(report: RunReport) {
  const plan = plannedVariants(report.driver);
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
  return null;
}

export function assertCompletePlan(report: RunReport) {
  const problem = planIdentityProblem(report);
  if (problem) throw new Error(problem);
  if (report.trials.length !== configurations.length * plannedVariants(report.driver).length * report.repeatsPerCase) {
    throw new Error('Artifact contains a missing trial in the evaluation plan.');
  }
}

export function replayReport(report: RunReport): RunReport {
  const replay = { ...report, source: 'replay' as const, coverage };
  return replay.schemaVersion === 1
    ? { ...replay, trials: evaluate(replay.trials) }
    : { ...replay, ...evaluateCalibratedRun(replay.trials, replay.calibration) };
}

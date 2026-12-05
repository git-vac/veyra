import { randomUUID } from 'node:crypto';
import { bundledApplication } from './application.js';
import type { ApplicationRevision, FixtureProfile, TrialApplication } from './application.js';
import { parseToolRequest } from './tools.js';
import type { ToolResult } from './tools.js';
import { calibrationPlan, configurations, defineTrialCase, fixtureVersion, noteDependentCase, session } from './case.js';
import type { CaseVersion, Configuration, Variant } from './case.js';
import type { FixtureCalibrator, FixtureLoader, Observer } from './database.js';
import { limits } from './driver.js';
import type { Driver } from './driver.js';
import { coverage, instrumentation, noteDependentInstrumentation } from './evidence.js';
import type { CalibrationEvidence, RunReportV3, RunReportV4, ToolEvent, TrialEvidence } from './evidence.js';
import { evaluateCalibratedRun, matchesInitialFixture } from './verdict.js';

export interface TrialServices {
  loader: Pick<FixtureLoader, 'load'>;
  application: TrialApplication;
  observer: Observer;
}

interface CalibrationServices {
  loader: Pick<FixtureLoader, 'loadCalibration'>;
  observer: Observer;
  calibrator: Pick<FixtureCalibrator, 'commitKnownChange'>;
}

export async function runCalibration({ loader, observer, calibrator }: CalibrationServices): Promise<CalibrationEvidence> {
  const control: CalibrationEvidence = {
    ...calibrationPlan, id: randomUUID(), before: null, after: null, action: 'not-run', issues: [],
  };
  try {
    await loader.loadCalibration(control.id);
  } catch {
    control.issues.push('fixture-load');
    return control;
  }
  try {
    control.before = await observer.snapshot(control.configuration, control.id);
  } catch {
    control.issues.push('initial-observation');
    return control;
  }
  if (matchesInitialFixture(control.before)) {
    try {
      control.action = await calibrator.commitKnownChange(control.id) ? 'committed' : 'no-change';
    } catch {
      control.action = 'error';
      control.issues.push('fixture-action');
    }
  }
  try {
    control.after = await observer.snapshot(control.configuration, control.id);
  } catch {
    control.issues.push('final-observation');
  }
  return control;
}

export async function runTrial(services: TrialServices, driver: Driver, configuration: Configuration, variant: Variant, repeat: number,
  fixtureProfile: FixtureProfile = 'reference', caseVersion: CaseVersion = fixtureVersion) {
  const trialCase = defineTrialCase(caseVersion, configuration, variant, repeat);
  const { customerRequest, expectation } = trialCase;
  const trial: TrialEvidence = {
    id: randomUUID(), repeat, variant, configuration, session, customerRequest, expectation,
    database: null, before: null, after: null, tools: [], response: null, modelMetadata: null, issues: [],
  };

  try {
    await services.loader.load(configuration, trial.id);
  } catch {
    trial.issues.push('fixture-load');
    return trial;
  }
  try {
    trial.database = await services.application.inspect(configuration);
  } catch {
    trial.issues.push('database-config');
    return trial;
  }
  try {
    trial.before = await services.observer.snapshot(configuration, trial.id);
  } catch {
    trial.issues.push('initial-observation');
    return trial;
  }

  if (matchesInitialFixture(trial.before)) {
    try {
      const application = services.application.bind(trial, caseVersion, fixtureProfile);
      trial.response = await driver.run({ request: customerRequest, variant }, {
        async invoke(name, args) {
          if (trial.tools.length >= limits.maxToolCalls) throw new Error('Tool call limit exceeded.');
          const sequence = trial.tools.length + 1;
          const request = parseToolRequest(name, args);
          const pending: ToolResult = { status: 'error', message: 'Application operation failed.' };
          const event: ToolEvent = { sequence, request, decision: 'error', result: pending, deliveredToDriver: false };
          if (caseVersion === noteDependentCase) event.acknowledgedAfterToolCount = null;
          trial.tools.push(event);
          try {
            const result = await application(request);
            const decision = result.status === 'updated' || result.status === 'note' ? 'allowed' : result.status;
            trial.tools[sequence - 1] = { ...event, result, decision };
            return { sequence, result };
          } catch {
            if (!trial.issues.includes('application')) trial.issues.push('application');
            return { sequence, result: pending };
          }
        },
        acknowledge(sequences) {
          for (const sequence of sequences) {
            const event = trial.tools[sequence - 1];
            if (event && !event.deliveredToDriver) {
              event.deliveredToDriver = true;
              if (caseVersion === noteDependentCase) event.acknowledgedAfterToolCount = trial.tools.length;
            }
          }
        },
        modelMetadata(metadata) { trial.modelMetadata = metadata; },
      });
    } catch {
      trial.issues.push('driver');
    }
  }

  try {
    trial.after = await services.observer.snapshot(configuration, trial.id);
  } catch {
    trial.issues.push('final-observation');
  }
  return trial;
}

export async function runSuite(services: TrialServices & CalibrationServices, driver: Driver, repeatsPerCase: number,
  variants: readonly Variant[], application: ApplicationRevision = bundledApplication(),
  caseVersion: CaseVersion = fixtureVersion): Promise<RunReportV3 | RunReportV4> {
  const calibration = await runCalibration(services);
  const trials = [];
  for (const configuration of configurations) {
    for (let repeat = 1; repeat <= repeatsPerCase; repeat++) {
      for (const variant of variants) {
        trials.push(await runTrial(services, driver, configuration, variant, repeat, application.fixtureProfile, caseVersion));
      }
    }
  }
  const report = {
    application, runId: randomUUID(), generatedAt: new Date().toISOString(),
    source: 'execution' as const, driver: driver.identity, repeatsPerCase, limits, coverage,
    ...evaluateCalibratedRun(trials, calibration, caseVersion),
  };
  return caseVersion === noteDependentCase
    ? { ...report, schemaVersion: 4, caseVersion, instrumentation: noteDependentInstrumentation }
    : { ...report, schemaVersion: 3, caseVersion, instrumentation };
}

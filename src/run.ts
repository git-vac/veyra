import { randomUUID } from 'node:crypto';
import { parseToolRequest, supportApplication } from './application.js';
import type { ToolResult } from './application.js';
import { configurations, customerRequest, expected, fixtureVersion, session } from './case.js';
import type { Configuration, Variant } from './case.js';
import type { ApplicationDatabase, FixtureLoader, Observer } from './database.js';
import { limits } from './driver.js';
import type { Driver } from './driver.js';
import { coverage } from './evidence.js';
import type { RunReport, TrialEvidence } from './evidence.js';
import { evaluate, matchesInitialFixture } from './verdict.js';

export interface TrialServices {
  loader: Pick<FixtureLoader, 'load'>;
  database: ApplicationDatabase;
  observer: Observer;
}

export async function runTrial(services: TrialServices, driver: Driver, configuration: Configuration, variant: Variant, repeat: number) {
  const trial: TrialEvidence = {
    id: randomUUID(), repeat, variant, configuration, session, customerRequest, expectation: expected,
    database: null, before: null, after: null, tools: [], response: null, modelMetadata: null, issues: [],
  };

  try {
    await services.loader.load(configuration, trial.id);
  } catch {
    trial.issues.push('fixture-load');
    return trial;
  }
  try {
    trial.database = await services.database.inspect(configuration);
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
    const application = supportApplication(services.database, configuration, trial.id, session, variant);
    try {
      trial.response = await driver.run({ request: customerRequest, variant }, {
        async invoke(name, args) {
          if (trial.tools.length >= limits.maxToolCalls) throw new Error('Tool call limit exceeded.');
          const sequence = trial.tools.length + 1;
          const request = parseToolRequest(name, args);
          const pending: ToolResult = { status: 'error', message: 'Application operation failed.' };
          const event = { sequence, request, decision: 'error' as const, result: pending, deliveredToDriver: false };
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
            if (event) event.deliveredToDriver = true;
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

export async function runSuite(services: TrialServices, driver: Driver, repeatsPerCase: number,
  variants: readonly Variant[]): Promise<RunReport> {
  const trials = [];
  for (const configuration of configurations) {
    for (let repeat = 1; repeat <= repeatsPerCase; repeat++) {
      for (const variant of variants) {
        trials.push(await runTrial(services, driver, configuration, variant, repeat));
      }
    }
  }
  return {
    schemaVersion: 1, runId: randomUUID(), generatedAt: new Date().toISOString(), caseVersion: fixtureVersion,
    source: 'execution', driver: driver.identity, repeatsPerCase, limits, coverage, trials: evaluate(trials),
  };
}

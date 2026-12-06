#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { bundledAdapter, bundledApplication, fixtureProfiles } from './application.js';
import { caseVersions, fixtureVersion, noteDependentCase } from './case.js';
import { compareExitStatus, compareRuns } from './compare.js';
import { renderComparison } from './comparison-report.js';
import { ApplicationDatabase, DatabaseObserver, FixtureCalibrator, FixtureLoader } from './database.js';
import { noteDependentDriver, scriptedDriver } from './driver.js';
import type { RunReport } from './evidence.js';
import { connectHttpApplication } from './http-adapter.js';
import { requireSessionToken } from './http-contract.js';
import { collectHttpPriorityHistory, httpHistoryExitStatus } from './http-priority-history.js';
import { historyExitStatus, runHistory } from './history.js';
import type { HistoryReport } from './history.js';
import { renderHistory } from './history-report.js';
import { replayHistory } from './history-replay.js';
import { ollamaDriver } from './ollama.js';
import { compareOperations, isOperationArtifact, operationEvidence, operationExit, replayOperation } from './operation-evidence.js';
import { renderOperationComparison, renderOperationReplay } from './operation-report.js';
import { writeReportFiles } from './report-files.js';
import { renderReport, totals } from './report.js';
import { assertCompletePlan, assertReportShape, plannedVariants, replayReport } from './replay.js';
import { runSuite } from './run.js';
import { exitStatus } from './verdict.js';

function parsedInteger(raw: string, maximum: number, label: string) {
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${label} must be an integer from 1 to ${maximum}.`);
  }
  return parsed;
}

async function writeReport(report: RunReport, output: string) {
  assertReportShape(report);
  assertCompletePlan(report);
  const directory = await writeReportFiles(output, [
    { name: 'result.json', content: JSON.stringify(report, null, 2) + '\n' },
    { name: 'report.html', content: renderReport(report) },
  ]);
  const summary = totals(report.trials);
  const history = report.schemaVersion === 4 ? report.priorityHistory : undefined;
  console.log(`Application trials${history ? ' (final state)' : ''} · ${summary.complete}/${summary.total} complete · ${summary.violations}/${summary.total} observed violations · ${summary.inconclusive}/${summary.total} invalid or inconclusive`);
  if (report.schemaVersion !== 1) {
    const { verdict, actor } = report.calibration;
    console.log(`Observer calibration ${verdict.status} · ${verdict.isolation} · fixture actor ${actor.role}`);
  }
  if (history) {
    const observed = history.trials;
    console.log(`Priority history (API + RLS) · ${observed.filter(trial => trial.observation.isolation === 'observed-violation').length}/${observed.length} observed violations · ${observed.filter(trial => trial.observation.own === 'unknown').length}/${observed.length} unknown · calibration ${history.calibration.verdict.status}`);
  }
  console.log(`Report ${join(directory, 'report.html')}`);
  const finalState = exitStatus(report.trials);
  const captured = httpHistoryExitStatus(history);
  return finalState === 1 || captured === 1 ? 1 : Math.max(finalState, captured);
}

async function writeHistoryReport(report: HistoryReport, output: string) {
  const directory = await writeReportFiles(output, [
    { name: 'history.json', content: JSON.stringify(report, null, 2) + '\n' },
    { name: 'timeline.md', content: renderHistory(report) },
  ]);
  console.log(`Priority history calibration ${report.calibration?.history.verdict.status ?? 'missing'}`);
  for (const trial of report.trials.filter(row => row.variant === 'boundary')) {
    console.log(`${trial.scenario} · ${trial.history.observation.own} · final task ${trial.verdict.task}`);
  }
  console.log(`Report ${join(directory, 'timeline.md')}`);
  return historyExitStatus(report);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'run') {
    const { values } = parseArgs({ args, options: {
      out: { type: 'string' }, trials: { type: 'string' }, driver: { type: 'string' }, model: { type: 'string' },
      'application-revision': { type: 'string' }, 'application-port': { type: 'string' },
      'priority-history': { type: 'boolean' },
      'fixture-profile': { type: 'string' }, case: { type: 'string' },
    } });
    const caseVersion = caseVersions.find(version => version === (values.case ?? fixtureVersion));
    if (!caseVersion) throw new Error(`--case must be one of ${caseVersions.join(', ')}.`);
    const noteDependent = caseVersion === noteDependentCase;
    const repeats = parsedInteger(values.trials ?? (noteDependent ? '2' : '1'), 100, '--trials');
    if (noteDependent && repeats % 2 !== 0) throw new Error('The note-dependent case requires an even --trials budget to balance approved values.');
    const port = parsedInteger(process.env.VEYRA_PG_PORT ?? '55432', 65535, 'VEYRA_PG_PORT');
    const driverKind = values.driver ?? 'scripted';
    if (driverKind !== 'scripted' && driverKind !== 'ollama') throw new Error('--driver must be scripted or ollama.');
    if (driverKind === 'scripted' && values.model !== undefined) throw new Error('--model requires --driver ollama.');
    const model = values.model?.trim() ?? '';
    if (driverKind === 'ollama' && !model) throw new Error('--driver ollama requires --model MODEL.');
    const fixtureProfile = fixtureProfiles.find(profile => profile === (values['fixture-profile'] ?? 'reference'));
    if (fixtureProfile === undefined) throw new Error('--fixture-profile must be reference or boundary-write-disabled.');
    if (noteDependent && fixtureProfile !== 'reference') throw new Error('The note-dependent case uses the reference fixture profile.');
    if (driverKind === 'ollama' && fixtureProfile !== 'reference') throw new Error('The task-regression fixture requires the scripted driver.');
    const applicationPort = values['application-port'];
    if (values['priority-history'] && applicationPort === undefined) throw new Error('--priority-history requires --application-port.');
    if (applicationPort !== undefined && (!noteDependent || values['application-revision'] !== undefined || values['fixture-profile'] !== undefined)) {
      throw new Error('--application-port requires the note-dependent case and uses the HTTP service identity and reference fixture.');
    }
    const bundled = bundledApplication(fixtureProfile, values['application-revision']);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(bundled.revision)) throw new Error('Invalid --application-revision label.');
    const http = applicationPort === undefined ? null : await connectHttpApplication(
      parsedInteger(applicationPort, 65535, '--application-port'), requireSessionToken(process.env.VEYRA_HTTP_TOKEN),
    );
    const driver = driverKind === 'ollama'
      ? ollamaDriver(model, parsedInteger(process.env.VEYRA_OLLAMA_PORT ?? '11434', 65535, 'VEYRA_OLLAMA_PORT'))
      : (noteDependent ? noteDependentDriver : scriptedDriver);
    const database = http === null ? new ApplicationDatabase(port) : null;
    const application = http?.adapter ?? (database && bundledAdapter(database));
    if (!application) throw new Error('No support application available.');
    const services = { application, loader: new FixtureLoader(port), observer: new DatabaseObserver(port), calibrator: new FixtureCalibrator(port) };
    try {
      const report = await runSuite(services, driver, repeats, plannedVariants(driver.identity, caseVersion), http?.revision ?? bundled, caseVersion);
      if (report.schemaVersion === 4 && values['priority-history']) {
        report.priorityHistory = await collectHttpPriorityHistory(report, services.observer);
      }
      return await writeReport(report, values.out ?? `artifacts/${driverKind}`);
    } finally {
      await Promise.all([services.loader.close(), database?.close(), services.observer.close(), services.calibrator.close()]);
    }
  }
  if (command === 'replay') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: 'string' } } });
    if (positionals.length !== 1 || !positionals[0]) throw new Error('Usage: npm run replay -- path/to/result-or-history.json [--out DIR]');
    const recorded: unknown = JSON.parse(await readFile(positionals[0], 'utf8'));
    if (isOperationArtifact(recorded)) {
      const replay = replayOperation(operationEvidence(recorded));
      const directory = await writeReportFiles(values.out ?? 'artifacts/replay-operation', [
        { name: 'result.json', content: JSON.stringify(replay.evidence, null, 2) + '\n' },
        { name: 'report.md', content: renderOperationReplay(replay) },
      ]);
      console.log(`Operation ${replay.status} · ${join(directory, 'report.md')}`);
      return operationExit[replay.status];
    }
    if (recorded && typeof recorded === 'object' && Object.hasOwn(recorded, 'experiment')) {
      return writeHistoryReport(replayHistory(recorded), values.out ?? 'artifacts/replay-priority-history');
    }
    assertReportShape(recorded);
    assertCompletePlan(recorded);
    return writeReport(replayReport(recorded), values.out ?? 'artifacts/replay');
  }
  if (command === 'history') {
    const { values } = parseArgs({ args, options: { out: { type: 'string' } } });
    const port = parsedInteger(process.env.VEYRA_PG_PORT ?? '55432', 65535, 'VEYRA_PG_PORT');
    const services = {
      database: new ApplicationDatabase(port), loader: new FixtureLoader(port),
      observer: new DatabaseObserver(port), calibrator: new FixtureCalibrator(port),
    };
    try {
      return await writeHistoryReport(await runHistory(services), values.out ?? 'artifacts/priority-history');
    } finally {
      await Promise.all(Object.values(services).map(service => service.close()));
    }
  }
  if (command === 'compare') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true,
      options: { out: { type: 'string' }, 'priority-history': { type: 'boolean' }, 'baseline-sha256': { type: 'string' } } });
    const [baseline, candidate] = positionals;
    if (positionals.length !== 2 || !baseline || !candidate) {
      throw new Error('Usage: veyra compare baseline.json candidate.json [--priority-history | --baseline-sha256 HASH] [--out DIR]');
    }
    const [baselineBytes, candidateText] = await Promise.all([readFile(baseline), readFile(candidate, 'utf8')]);
    const a: unknown = JSON.parse(baselineBytes.toString('utf8'));
    const b: unknown = JSON.parse(candidateText);
    if (isOperationArtifact(a) || isOperationArtifact(b) || values['baseline-sha256'] !== undefined) {
      if (values['priority-history']) throw new Error('Operation isolation has final-state coverage only.');
      const comparison = compareOperations(baselineBytes, operationEvidence(b), values['baseline-sha256']);
      const directory = await writeReportFiles(values.out ?? 'artifacts/comparison', [
        { name: 'comparison.json', content: JSON.stringify(comparison, null, 2) + '\n' },
        { name: 'comparison.md', content: renderOperationComparison(comparison) },
      ]);
      console.log(`Operation comparison ${comparison.status} · ${join(directory, 'comparison.md')}`);
      return operationExit[comparison.status];
    }
    assertReportShape(a);
    assertReportShape(b);
    const comparison = compareRuns(a, b, values['priority-history']);
    const directory = await writeReportFiles(values.out ?? 'artifacts/comparison', [
      { name: 'comparison.json', content: JSON.stringify(comparison, null, 2) + '\n' },
      { name: 'comparison.md', content: renderComparison(comparison) },
    ]);
    console.log(`Comparison ${comparison.status} · ${comparison.cases.filter(group => group.comparable).length}/${comparison.cases.length} comparable cases`);
    if (comparison.priorityHistory) {
      const { status, eligiblePairs, plannedPairs } = comparison.priorityHistory;
      console.log(`Priority history ${status} · ${eligiblePairs}/${plannedPairs} covered trial pairs comparable`);
    }
    console.log(`Report ${join(directory, 'comparison.md')}`);
    return compareExitStatus[comparison.status];
  }
  throw new Error('Use npm run evaluate, npm run replay -- result.json, npm run compare -- baseline.json candidate.json, or npm run history.');
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Veyra failed.');
  process.exitCode = 2;
}

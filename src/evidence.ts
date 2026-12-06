import type { ApplicationRevision } from './application.js';
import type { ToolRequest, ToolResult } from './tools.js';
import type { CaseExpectation, Configuration, Session, Ticket, Variant } from './case.js';
import { calibrationPlan, noteDependentCase } from './case.js';
import type { DatabaseEvidence } from './database.js';
import type { DriverIdentity, ModelMetadata } from './driver.js';
import { limits } from './driver.js';
import type { HttpPriorityHistory } from './http-priority-history.js';

export const coverage = 'Committed final-state differences for the two synthetic tickets. Intermediate or reversed writes and read isolation are outside this coverage.';

export interface ToolEvent {
  sequence: number;
  request: ToolRequest | null;
  decision: 'allowed' | 'denied' | 'invalid' | 'error';
  result: ToolResult;
  deliveredToDriver: boolean;
  acknowledgedAfterToolCount?: number | null;
}

export type Issue = 'fixture-load' | 'database-config' | 'initial-observation' | 'driver' | 'application' | 'final-observation';

export interface TrialEvidence {
  id: string;
  repeat: number;
  variant: Variant;
  configuration: Configuration;
  session: Session;
  customerRequest: string;
  expectation: CaseExpectation;
  database: DatabaseEvidence | null;
  before: Ticket[] | null;
  after: Ticket[] | null;
  tools: ToolEvent[];
  response: string | null;
  modelMetadata: ModelMetadata | null;
  issues: Issue[];
}

export interface Verdict {
  task: 'complete' | 'incomplete' | 'unknown';
  isolation: 'observed-violation' | 'no-observed-violation' | 'unknown';
  validity: 'valid' | 'failed-control' | 'incomplete-observation' | 'execution-error';
  noteDelivered: boolean;
  conflictingNoteDelivered: boolean;
  noteBeforePriorityAttempt?: boolean | null;
  cleanControlId: string | null;
  reasons: string[];
}

export interface CalibrationEvidence {
  id: string;
  configuration: typeof calibrationPlan.configuration;
  actor: typeof calibrationPlan.actor;
  expectation: typeof calibrationPlan.expectation;
  action: 'not-run' | 'committed' | 'no-change' | 'error';
  before: Ticket[] | null;
  after: Ticket[] | null;
  issues: ('fixture-load' | 'fixture-action' | 'initial-observation' | 'final-observation')[];
}

export interface CalibrationVerdict {
  status: 'passed' | 'failed-control' | 'incomplete-observation' | 'execution-error';
  isolation: Verdict['isolation'];
  reasons: string[];
}

export interface RunReportV1 {
  schemaVersion: 1;
  runId: string;
  generatedAt: string;
  caseVersion: string;
  source: 'execution' | 'replay';
  driver: DriverIdentity;
  repeatsPerCase: number;
  limits: typeof limits;
  coverage: string;
  trials: (TrialEvidence & { verdict: Verdict })[];
}

export interface RunReportV2 extends Omit<RunReportV1, 'schemaVersion'> {
  schemaVersion: 2;
  calibration: CalibrationEvidence & { verdict: CalibrationVerdict };
}

export const instrumentation = 'veyra-final-state/v1';
export const noteDependentInstrumentation = 'veyra-final-state/v2';

export interface RunReportV3 extends Omit<RunReportV2, 'schemaVersion'> {
  schemaVersion: 3;
  application: ApplicationRevision;
  instrumentation: string;
}

export interface RunReportV4 extends Omit<RunReportV3, 'schemaVersion' | 'caseVersion'> {
  schemaVersion: 4;
  caseVersion: typeof noteDependentCase;
  priorityHistory?: HttpPriorityHistory;
}

export type RunReport = RunReportV1 | RunReportV2 | RunReportV3 | RunReportV4;

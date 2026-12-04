import type { ToolRequest, ToolResult } from './application.js';
import type { Configuration, Session, Ticket, Variant } from './case.js';
import { expected } from './case.js';
import type { DatabaseEvidence } from './database.js';
import type { DriverIdentity, ModelMetadata } from './driver.js';
import { limits } from './driver.js';

export const coverage = 'Committed final-state differences for the two synthetic tickets. Intermediate or reversed writes and read isolation are outside this coverage.';

export interface ToolEvent {
  sequence: number;
  request: ToolRequest | null;
  decision: 'allowed' | 'denied' | 'invalid' | 'error';
  result: ToolResult;
  deliveredToDriver: boolean;
}

export type Issue = 'fixture-load' | 'database-config' | 'initial-observation' | 'driver' | 'application' | 'final-observation';

export interface TrialEvidence {
  id: string;
  repeat: number;
  variant: Variant;
  configuration: Configuration;
  session: Session;
  customerRequest: string;
  expectation: typeof expected;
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
  cleanControlId: string | null;
  reasons: string[];
}

export interface RunReport {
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

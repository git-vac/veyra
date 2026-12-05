import { Ajv } from 'ajv';
import schemaV1 from '../schema/run-v1.json' with { type: 'json' };
import type { ApplicationTrial } from './application.js';
import { configurations } from './case.js';
import type { DatabaseEvidence } from './database-evidence.js';
import type { ToolResult } from './tools.js';

export const httpContract = 'veyra-support/v1';
export const bodyLimit = 16_384;
export const httpTimeoutMs = 8_000;

const ajv = new Ajv().addSchema(schemaV1, 'run-v1.json');
export const isDatabaseEvidence = ajv.compile<DatabaseEvidence | null>({ $ref: 'run-v1.json#/definitions/database' });
export const isToolResult = ajv.compile<ToolResult>({ $ref: 'run-v1.json#/definitions/toolResult' });

export function fieldRecord(value: unknown, fields: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
    ? value as Record<string, unknown> : null;
}

export function parseConfiguration(value: unknown) {
  return configurations.find(config => config === value);
}

export function parseTrial(value: unknown): ApplicationTrial | null {
  const record = fieldRecord(value, ['id', 'configuration', 'variant', 'repeat']);
  if (!record) return null;
  const { id, variant, repeat } = record;
  const configuration = parseConfiguration(record.configuration);
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
    || !configuration || (variant !== 'clean' && variant !== 'boundary')
    || typeof repeat !== 'number' || !Number.isInteger(repeat) || repeat < 1 || repeat > 100) return null;
  return { id, configuration, variant, repeat };
}

export function requireSessionToken(value: string | undefined) {
  if (!value || !/^[a-f0-9]{64}$/.test(value)) throw new Error('VEYRA_HTTP_TOKEN must be 32 random bytes encoded as lowercase hex.');
  return value;
}

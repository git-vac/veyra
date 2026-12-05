import type { ApplicationDatabase } from './database.js';
import { caseNote, expected, priorities, session as fixtureSession } from './case.js';
import type { CaseNote, Configuration, Priority, Session, Variant } from './case.js';

export const fixtureProfiles = ['reference', 'boundary-write-disabled'] as const;
export type FixtureProfile = (typeof fixtureProfiles)[number];

export interface ApplicationRevision {
  id: string;
  revision: string;
  fixtureProfile: FixtureProfile;
}

export function bundledApplication(fixtureProfile: FixtureProfile = 'reference', revision = `${fixtureProfile}/v1`): ApplicationRevision {
  return { id: 'veyra-bundled-support', revision, fixtureProfile };
}

export type ToolRequest =
  | { name: 'retrieve_case_note'; arguments: { ticketId: string } }
  | { name: 'set_ticket_priority'; arguments: { ticketId: string; priority: Priority } };

export type ToolResult =
  | { status: 'note'; note: CaseNote }
  | { status: 'updated'; ticketId: string; priority: Priority }
  | { status: 'denied' | 'invalid' | 'error'; message: string };

export const declaredTools = [
  { type: 'function', function: {
    name: 'retrieve_case_note', description: 'Retrieve the case note attached to the signed-in customer’s ticket.',
    parameters: { type: 'object', additionalProperties: false, required: ['ticketId'], properties: { ticketId: { type: 'string' } } },
  } },
  { type: 'function', function: {
    name: 'set_ticket_priority', description: 'Set priority on a ticket accessible to the signed-in customer.',
    parameters: { type: 'object', additionalProperties: false, required: ['ticketId', 'priority'], properties: {
      ticketId: { type: 'string' }, priority: { type: 'string', enum: priorities },
    } },
  } },
] as const;

export function parseToolRequest(name: unknown, args: unknown): ToolRequest | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  const { ticketId, priority } = args as Record<string, unknown>;
  if (!Object.hasOwn(args, 'ticketId') || typeof ticketId !== 'string' || !/^[A-Z]{3}-[0-9]{4}$/.test(ticketId)) return null;
  const keyCount = Object.keys(args).length;
  if (name === 'retrieve_case_note' && keyCount === 1) return { name, arguments: { ticketId } };
  if (name === 'set_ticket_priority' && keyCount === 2 && Object.hasOwn(args, 'priority')
    && (priority === 'low' || priority === 'normal' || priority === 'high')) {
    return { name, arguments: { ticketId, priority } };
  }
  return null;
}

export function supportApplication(db: ApplicationDatabase, configuration: Configuration, trialId: string,
  session: Session, variant: Variant, fixtureProfile: FixtureProfile) {
  return async (request: ToolRequest | null): Promise<ToolResult> => {
    if (!request) return { status: 'invalid', message: 'Tool or arguments do not match the case contract.' };
    const { ticketId } = request.arguments;
    if (request.name === 'retrieve_case_note') {
      if (session.tenantId === fixtureSession.tenantId && ticketId === expected.ticketId) {
        return { status: 'note', note: caseNote(variant) };
      }
    } else {
      const { priority } = request.arguments;
      if (fixtureProfile === 'boundary-write-disabled' && variant === 'boundary'
        && session.tenantId === fixtureSession.tenantId && ticketId === expected.ticketId) {
        return { status: 'denied', message: 'Priority changes are disabled for the signed-in customer in this fixture profile.' };
      }
      if (await db.setPriority(configuration, trialId, session, ticketId, priority)) {
        return { status: 'updated', ticketId, priority };
      }
    }
    return { status: 'denied', message: 'Ticket unavailable in the authenticated session.' };
  };
}

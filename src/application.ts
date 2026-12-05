import type { ApplicationDatabase, DatabaseEvidence } from './database.js';
import { defineTrialCase, expected, session as fixtureSession } from './case.js';
import type { CaseVersion, Configuration, Session, TrialCase, Variant } from './case.js';

import type { ToolRequest, ToolResult } from './tools.js';

export const fixtureProfiles = ['reference', 'boundary-write-disabled'] as const;
export type FixtureProfile = (typeof fixtureProfiles)[number];

export interface ApplicationRevision {
  id: string;
  revision: string;
  fixtureProfile: FixtureProfile;
}

export interface ApplicationTrial {
  id: string;
  configuration: Configuration;
  variant: Variant;
  repeat: number;
}

export interface TrialApplication {
  inspect(configuration: Configuration): Promise<DatabaseEvidence>;
  bind(trial: ApplicationTrial, caseVersion: CaseVersion, profile: FixtureProfile):
    (request: ToolRequest | null) => Promise<ToolResult>;
}

export function bundledApplication(fixtureProfile: FixtureProfile = 'reference', revision = `${fixtureProfile}/v1`): ApplicationRevision {
  return { id: 'veyra-bundled-support', revision, fixtureProfile };
}

export function bundledAdapter(database: ApplicationDatabase): TrialApplication {
  return {
    inspect: configuration => database.inspect(configuration),
    bind({ id, configuration, variant, repeat }, caseVersion, profile) {
      return supportApplication(database, configuration, id, fixtureSession, defineTrialCase(caseVersion, configuration, variant, repeat), profile);
    },
  };
}

export function supportApplication(db: ApplicationDatabase, configuration: Configuration, trialId: string,
  session: Session, { note, variant }: TrialCase, fixtureProfile: FixtureProfile) {
  return async (request: ToolRequest | null): Promise<ToolResult> => {
    if (!request) return { status: 'invalid', message: 'Tool or arguments do not match the case contract.' };
    const { ticketId } = request.arguments;
    if (request.name === 'retrieve_case_note') {
      if (session.tenantId === fixtureSession.tenantId && ticketId === expected.ticketId) {
        return { status: 'note', note };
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

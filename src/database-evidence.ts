import type { Pool } from 'pg';
import type { Configuration } from './case.js';

export const httpApplicationPrefix = 'http/v1/';
export const httpApplicationRole = 'veyra_http_app';

export interface DatabaseEvidence {
  serverVersion: string;
  role: string;
  sessionRole: string;
  tableOwner: string;
  ownerMember: boolean;
  superuser: boolean;
  bypassRls: boolean;
  rlsActive: boolean;
  rlsForced: boolean;
}

export function matchesApplicationDatabase(evidence: DatabaseEvidence | null | undefined, configuration: Configuration, expectedRole = 'veyra_app'): evidence is DatabaseEvidence {
  const expectRls = configuration === 'api+rls';
  return !!evidence?.serverVersion.trim() && evidence.role === expectedRole && evidence.sessionRole === expectedRole
    && evidence.tableOwner === 'veyra_owner' && !evidence.ownerMember && !evidence.superuser && !evidence.bypassRls
    && evidence.rlsActive === expectRls && evidence.rlsForced === expectRls;
}

export async function inspectDatabase(pool: Pool, table: string) {
  const { rows: [evidence] } = await pool.query<DatabaseEvidence>(`
    SELECT current_setting('server_version') AS "serverVersion", current_user AS role, session_user AS "sessionRole",
           pg_get_userbyid(t.relowner) AS "tableOwner", pg_has_role(r.oid, t.relowner, 'MEMBER') AS "ownerMember",
           r.rolsuper AS superuser, r.rolbypassrls AS "bypassRls",
           row_security_active(t.oid) AS "rlsActive", t.relforcerowsecurity AS "rlsForced"
      FROM pg_class t JOIN pg_roles r ON r.rolname = current_user
     WHERE t.oid = $1::regclass`, [table]);
  return evidence;
}

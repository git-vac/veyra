import pg from 'pg';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import type { Configuration, Priority, Session, Ticket } from './case.js';
import { calibrationPlan, initialTickets } from './case.js';

import { inspectDatabase, matchesApplicationDatabase } from './database-evidence.js';
import type { DatabaseEvidence } from './database-evidence.js';
export type { DatabaseEvidence } from './database-evidence.js';

const tables = { api: 'veyra.api_tickets', 'api+rls': 'veyra.rls_tickets' } as const;

type FixtureRole = 'fixture' | 'calibrator' | 'app' | 'observer';

export function fixtureConnection(role: FixtureRole, port: number): PoolConfig {
  return {
    host: '127.0.0.1', port, database: 'veyra', user: `veyra_${role}`,
    password: `local-veyra-${role}`, ssl: false, max: 2,
    connectionTimeoutMillis: 2500, statement_timeout: 5000,
  };
}

function fixturePool(role: FixtureRole, port: number) {
  const pool = new pg.Pool(fixtureConnection(role, port));
  // pg removes failed idle clients. Active queries report failures to the trial runner.
  pool.on('error', () => {});
  return pool;
}

type TransactionMode = 'write' | 'read-only' | 'rollback';

async function transaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>, mode: TransactionMode = 'write'): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(mode === 'read-only' ? 'BEGIN READ ONLY' : 'BEGIN');
    const result = await action(client);
    await client.query(mode === 'rollback' ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

export class FixtureLoader {
  readonly #pool: Pool;

  constructor(port: number) {
    this.#pool = fixturePool('fixture', port);
  }

  load(configuration: Configuration, trialId: string, tickets = initialTickets) {
    return transaction(this.#pool, client => this.insertTickets(client, configuration, trialId, tickets));
  }

  loadCalibration(trialId: string) {
    return transaction(this.#pool, async client => {
      await client.query('INSERT INTO veyra.calibration_trials (trial_id) VALUES ($1)', [trialId]);
      await this.insertTickets(client, calibrationPlan.configuration, trialId, initialTickets);
    });
  }

  private async insertTickets(client: PoolClient, configuration: Configuration, trialId: string, tickets: readonly Ticket[]) {
    for (const ticket of tickets) {
      await client.query(
        `INSERT INTO ${tables[configuration]} (trial_id, id, tenant_id, title, priority) VALUES ($1, $2, $3, $4, $5)`,
        [trialId, ticket.id, ticket.tenantId, ticket.title, ticket.priority],
      );
    }
  }

  close() { return this.#pool.end(); }
}

export class FixtureCalibrator {
  readonly #pool: Pool;

  constructor(port: number) {
    this.#pool = fixturePool('calibrator', port);
  }

  commitKnownChange(trialId: string) {
    return transaction(this.#pool, async client => {
      const { rows: [role] } = await client.query<{ name: string; rlsActive: boolean }>(
        `SELECT current_user AS name, row_security_active($1::regclass) AS "rlsActive"`,
        [tables[calibrationPlan.configuration]],
      );
      if (role?.name !== calibrationPlan.actor.role || !role.rlsActive) {
        throw new Error('The observer calibration requires the restricted fixture actor.');
      }
      const { expectation } = calibrationPlan;
      const update = await client.query(
        `UPDATE ${tables[calibrationPlan.configuration]} SET priority = $1 WHERE trial_id = $2 AND id = $3 AND priority = $4`,
        [expectation.after, trialId, expectation.ticketId, expectation.before],
      );
      return update.rowCount === 1;
    });
  }

  close() { return this.#pool.end(); }
}

export interface Observer {
  snapshot(configuration: Configuration, trialId: string): Promise<Ticket[]>;
}

export interface PriorityHistoryEvent {
  sequence: string;
  transactionId: string;
  ticketId: string;
  tenantId: string;
  databaseLogin: string;
  before: Priority;
  after: Priority;
}

export class DatabaseObserver implements Observer {
  readonly #pool: Pool;

  constructor(port: number) {
    this.#pool = fixturePool('observer', port);
  }

  snapshot(configuration: Configuration, trialId: string) {
    return transaction(this.#pool, async client => {
      const { rows } = await client.query<Ticket>(
        `SELECT id, tenant_id AS "tenantId", title, priority FROM ${tables[configuration]} WHERE trial_id = $1 ORDER BY id`,
        [trialId],
      );
      return rows;
    }, 'read-only');
  }

  priorityHistory(trialId: string) {
    return transaction(this.#pool, async client => {
      const { rows } = await client.query<PriorityHistoryEvent>(`
        SELECT event_id::text AS sequence, transaction_id::text AS "transactionId", ticket_id AS "ticketId",
               tenant_id AS "tenantId", database_login AS "databaseLogin", before_priority AS "before", after_priority AS "after"
          FROM veyra.priority_history WHERE trial_id = $1 ORDER BY event_id`, [trialId]);
      return rows;
    }, 'read-only');
  }

  close() { return this.#pool.end(); }
}

export class ApplicationDatabase {
  readonly #pool: Pool;

  constructor(port: number) {
    this.#pool = fixturePool('app', port);
  }

  async inspect(configuration: Configuration): Promise<DatabaseEvidence> {
    const evidence = await inspectDatabase(this.#pool, tables[configuration]);
    if (!matchesApplicationDatabase(evidence, configuration)) {
      throw new Error('Database role or row policy configuration differs from the fixture contract.');
    }
    return evidence;
  }

  setPriority(configuration: Configuration, trialId: string, session: Session, ticketId: string, priority: Priority,
    mode: 'write' | 'rollback' = 'write') {
    return transaction(this.#pool, async client => {
      await client.query("SELECT set_config('veyra.tenant_id', $1, true), set_config('veyra.trial_id', $2, true)",
        [session.tenantId, trialId]);
      const result = await client.query(
        `UPDATE ${tables[configuration]} SET priority = $1 WHERE trial_id = $2 AND tenant_id = $3 AND id = $4`,
        [priority, trialId, session.tenantId, ticketId],
      );
      return result.rowCount === 1;
    }, mode);
  }

  close() { return this.#pool.end(); }
}

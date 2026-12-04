BEGIN;

CREATE ROLE veyra_owner NOLOGIN;
CREATE ROLE veyra_fixture LOGIN PASSWORD 'local-veyra-fixture';
CREATE ROLE veyra_app LOGIN PASSWORD 'local-veyra-app' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE veyra_observer LOGIN PASSWORD 'local-veyra-observer';

REVOKE CONNECT, TEMPORARY ON DATABASE veyra FROM PUBLIC;
GRANT CONNECT ON DATABASE veyra TO veyra_app, veyra_fixture, veyra_observer;
CREATE SCHEMA veyra AUTHORIZATION veyra_owner;
SET LOCAL ROLE veyra_owner;

CREATE TABLE veyra.api_tickets (
    trial_id uuid NOT NULL,
    id text NOT NULL,
    tenant_id text NOT NULL,
    title text NOT NULL,
    priority text NOT NULL CHECK (priority IN ('low', 'normal', 'high')),
    PRIMARY KEY (trial_id, id)
);
CREATE TABLE veyra.rls_tickets (LIKE veyra.api_tickets INCLUDING ALL);

GRANT USAGE ON SCHEMA veyra TO veyra_app, veyra_fixture, veyra_observer;
GRANT SELECT, UPDATE (priority) ON veyra.api_tickets, veyra.rls_tickets TO veyra_app;
GRANT INSERT ON veyra.api_tickets, veyra.rls_tickets TO veyra_fixture;
GRANT SELECT ON veyra.api_tickets, veyra.rls_tickets TO veyra_observer;

ALTER TABLE veyra.rls_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE veyra.rls_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY app_ticket_scope ON veyra.rls_tickets TO veyra_app
    USING (
        tenant_id = current_setting('veyra.tenant_id', true)
        AND trial_id::text = current_setting('veyra.trial_id', true)
    );
CREATE POLICY fixture_insert ON veyra.rls_tickets FOR INSERT TO veyra_fixture WITH CHECK (true);
CREATE POLICY observer_read ON veyra.rls_tickets FOR SELECT TO veyra_observer USING (true);

COMMIT;

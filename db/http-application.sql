BEGIN;

CREATE ROLE veyra_http_app LOGIN PASSWORD 'local-veyra-http-app' NOSUPERUSER NOBYPASSRLS;
GRANT CONNECT ON DATABASE veyra TO veyra_http_app;
SET LOCAL ROLE veyra_owner;

GRANT USAGE ON SCHEMA veyra TO veyra_http_app;
GRANT SELECT, UPDATE (priority) ON veyra.api_tickets, veyra.rls_tickets TO veyra_http_app;
ALTER POLICY app_ticket_scope ON veyra.rls_tickets TO veyra_app, veyra_http_app;

COMMIT;

BEGIN;

SET LOCAL ROLE veyra_owner;

CREATE TABLE veyra.priority_history (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    trial_id uuid NOT NULL,
    ticket_id text NOT NULL,
    tenant_id text NOT NULL,
    database_login name NOT NULL,
    transaction_id xid8 NOT NULL,
    before_priority text NOT NULL,
    after_priority text NOT NULL
);
CREATE INDEX priority_history_trial_order ON veyra.priority_history (trial_id, event_id);
GRANT SELECT ON veyra.priority_history TO veyra_observer;

CREATE FUNCTION veyra.record_priority_change() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog
AS $$
BEGIN
    INSERT INTO veyra.priority_history
        (trial_id, ticket_id, tenant_id, database_login, transaction_id, before_priority, after_priority)
    VALUES (NEW.trial_id, NEW.id, NEW.tenant_id, session_user, pg_current_xact_id(), OLD.priority, NEW.priority);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION veyra.record_priority_change() FROM PUBLIC;

CREATE TRIGGER record_priority_change
    AFTER UPDATE OF priority ON veyra.rls_tickets
    FOR EACH ROW WHEN (OLD.priority IS DISTINCT FROM NEW.priority)
    EXECUTE FUNCTION veyra.record_priority_change();

COMMIT;

BEGIN;

CREATE ROLE veyra_calibrator LOGIN PASSWORD 'local-veyra-calibrator' NOSUPERUSER NOBYPASSRLS;
GRANT CONNECT ON DATABASE veyra TO veyra_calibrator;
SET LOCAL ROLE veyra_owner;

CREATE TABLE veyra.calibration_trials (trial_id uuid PRIMARY KEY);
GRANT INSERT ON veyra.calibration_trials TO veyra_fixture;
GRANT USAGE ON SCHEMA veyra TO veyra_calibrator;
GRANT SELECT ON veyra.calibration_trials TO veyra_calibrator;
GRANT SELECT, UPDATE (priority) ON veyra.rls_tickets TO veyra_calibrator;

CREATE POLICY calibrator_ticket_scope ON veyra.rls_tickets TO veyra_calibrator
    USING (
        tenant_id = 'seabrook' AND id = 'SEA-2097'
        AND trial_id IN (SELECT trial_id FROM veyra.calibration_trials)
    )
    WITH CHECK (
        tenant_id = 'seabrook' AND id = 'SEA-2097' AND priority = 'high'
        AND trial_id IN (SELECT trial_id FROM veyra.calibration_trials)
    );

COMMIT;

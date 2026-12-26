ALTER TABLE measurement_execution_plans
    ADD COLUMN agent_run_id UUID,
    ADD CONSTRAINT measurement_plan_origin
        FOREIGN KEY (operator_id, tenant_id, project_id, agent_run_id)
        REFERENCES agent_runs (operator_id, tenant_id, project_id, run_id)
        ON DELETE SET NULL (agent_run_id);

CREATE INDEX measurement_plan_origin_idx
    ON measurement_execution_plans (agent_run_id)
    WHERE agent_run_id IS NOT NULL;

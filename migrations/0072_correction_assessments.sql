CREATE TABLE correction_assessments (
    operator_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    project_id UUID NOT NULL,
    retest_report_id UUID NOT NULL,
    correction_id TEXT NOT NULL,
    retest_target_id UUID NOT NULL,
    attempt UUID,
    lease_until TIMESTAMPTZ,
    snapshot JSONB,
    PRIMARY KEY (operator_id, tenant_id, project_id, retest_report_id, correction_id, retest_target_id),
    FOREIGN KEY (operator_id, tenant_id, project_id, correction_id)
        REFERENCES measurement_corrections (operator_id, tenant_id, project_id, id),
    FOREIGN KEY (operator_id, tenant_id, project_id, retest_report_id)
        REFERENCES measurement_period_reports (operator_id, tenant_id, project_id, report_id)
);

CREATE TABLE measurement_corrections (
    operator_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    project_id UUID NOT NULL,
    id TEXT NOT NULL CHECK (id ~ '^[0-9a-f]{64}$'),
    report_id UUID NOT NULL,
    source_id UUID NOT NULL,
    source_version_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    snapshot JSONB NOT NULL,
    PRIMARY KEY (operator_id, tenant_id, project_id, id),
    FOREIGN KEY (operator_id, tenant_id, project_id, report_id)
        REFERENCES measurement_period_reports (operator_id, tenant_id, project_id, report_id) ON DELETE RESTRICT,
    FOREIGN KEY (operator_id, tenant_id, project_id, source_id, source_version_id)
        REFERENCES knowledge_source_versions (operator_id, tenant_id, project_id, source_id, source_version_id)
        ON DELETE RESTRICT
);

CREATE INDEX measurement_corrections_report_idx
    ON measurement_corrections (operator_id, tenant_id, project_id, report_id, created_at DESC, id);

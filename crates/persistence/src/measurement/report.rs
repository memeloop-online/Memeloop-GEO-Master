use async_trait::async_trait;
use chrono::{DateTime, Utc};
use geo_domain::{
    AppError, AssessOnce, AssessmentEvidence, AssessmentKey, CorrectionAssessment, ErrorCode,
    MeasurementCorrection, MeasurementPeriodReport, MeasurementPeriodReportSummary,
    MeasurementReportQuestionSet, ProjectId, ReportRepository, ReportSnapshot, TenantScope,
    validate_correction, validate_measurement_period_correction,
};
use sqlx::{PgPool, types::Json};
use std::time::Duration;
use uuid::Uuid;

#[derive(Clone)]
pub struct PgReportRepository {
    pub(crate) pool: PgPool,
}

impl PgReportRepository {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub fn from_database(database: &crate::Database) -> Self {
        Self::new(database.pool().clone())
    }

    /// A bounded, trusted scheduler scan. This global selector returns only
    /// scope identifiers; all subsequent reads and writes still use that
    /// explicit scope, and a concurrent replica is serialized on cycle write.
    pub async fn due_scopes(
        &self,
        now: DateTime<Utc>,
    ) -> Result<Vec<(TenantScope, Uuid)>, AppError> {
        Ok(self
            .due_scopes_after(now, None)
            .await?
            .into_iter()
            .map(|(_, scope, cycle)| (scope, cycle))
            .collect())
    }

    /// Keyset cursor makes later due cycles reachable even if earlier ones
    /// repeatedly fail their source reads. Advance the cursor after every
    /// returned page regardless of per-cycle outcome.
    pub async fn due_scopes_after(
        &self,
        now: DateTime<Utc>,
        after: Option<(DateTime<Utc>, Uuid)>,
    ) -> Result<Vec<(DateTime<Utc>, TenantScope, Uuid)>, AppError> {
        let rows: Vec<(DateTime<Utc>, Uuid, Uuid, Uuid, Uuid)> = sqlx::query_as(
            r#"SELECT c.cutoff_at, c.operator_id, c.tenant_id, c.project_id, c.cycle_id
               FROM optimization_cycles c
               WHERE c.cutoff_at <= $1
                 AND ($2::timestamptz IS NULL OR (c.cutoff_at,c.cycle_id) > ($2,$3))
                 AND NOT EXISTS (
                   SELECT 1 FROM report_snapshots r
                   WHERE r.operator_id=c.operator_id AND r.tenant_id=c.tenant_id
                     AND r.project_id=c.project_id AND r.cycle_id=c.cycle_id
                     AND r.revision=1
               )
               ORDER BY c.cutoff_at, c.cycle_id
               LIMIT 100"#,
        )
        .bind(now)
        .bind(after.map(|(cutoff, _)| cutoff))
        .bind(after.map(|(_, cycle)| cycle))
        .fetch_all(&self.pool)
        .await
        .map_err(database_error)?;
        Ok(rows
            .into_iter()
            .map(|(cutoff, operator, tenant, project, cycle)| {
                (
                    cutoff,
                    TenantScope::new(operator.into(), tenant.into(), Some(project.into())),
                    cycle,
                )
            })
            .collect())
    }
}

fn database_error(error: sqlx::Error) -> AppError {
    AppError::new(
        ErrorCode::DependencyUnavailable,
        format!("report database operation failed: {error}"),
    )
}

fn decode(value: serde_json::Value) -> Result<ReportSnapshot, AppError> {
    serde_json::from_value(value)
        .map_err(|_| AppError::new(ErrorCode::Internal, "stored report snapshot is invalid"))
}

fn decode_measurement(value: serde_json::Value) -> Result<MeasurementPeriodReport, AppError> {
    serde_json::from_value(value)
        .map_err(|_| AppError::new(ErrorCode::Internal, "stored measurement report is invalid"))
}

#[derive(sqlx::FromRow)]
struct MeasurementReportSummaryRow {
    report_id: Uuid,
    project_id: Uuid,
    revision: i32,
    correction_of: Option<Uuid>,
    report_window_start_at: DateTime<Utc>,
    report_window_end_at: DateTime<Utc>,
    report_timezone: String,
    evidence_as_of: DateTime<Utc>,
    question_set_id: Option<Uuid>,
    question_set_version_id: Option<Uuid>,
}

impl TryFrom<MeasurementReportSummaryRow> for MeasurementPeriodReportSummary {
    type Error = AppError;

    fn try_from(row: MeasurementReportSummaryRow) -> Result<Self, Self::Error> {
        let invalid = || {
            AppError::new(
                ErrorCode::Internal,
                "stored measurement report metadata is invalid",
            )
        };
        let question_set = match (row.question_set_id, row.question_set_version_id) {
            (None, None) => None,
            (Some(question_set_id), Some(question_set_version_id)) => {
                Some(MeasurementReportQuestionSet {
                    question_set_id,
                    question_set_version_id,
                })
            }
            _ => return Err(invalid()),
        };
        let revision = u32::try_from(row.revision).map_err(|_| invalid())?;
        if revision == 0 {
            return Err(invalid());
        }
        Ok(Self {
            report_id: row.report_id,
            project_id: row.project_id.into(),
            question_set,
            revision,
            correction_of: row.correction_of,
            report_window_start_at: row.report_window_start_at,
            report_window_end_at: row.report_window_end_at,
            report_timezone: row.report_timezone,
            evidence_as_of: row.evidence_as_of,
        })
    }
}

#[async_trait]
impl ReportRepository for PgReportRepository {
    async fn save_measurement_correction(
        &self,
        scope: &TenantScope,
        task: MeasurementCorrection,
    ) -> Result<MeasurementCorrection, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        sqlx::query(
            "INSERT INTO measurement_corrections
                (operator_id, tenant_id, project_id, id, report_id, source_id, source_version_id, created_at, snapshot)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (operator_id, tenant_id, project_id, id) DO NOTHING",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project.as_uuid())
        .bind(&task.id)
        .bind(task.report_id)
        .bind(task.source_id)
        .bind(task.source_version_id)
        .bind(task.created_at)
        .bind(Json(&task))
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
        // A separate statement can see the concurrent winner after ON CONFLICT waits.
        let Json(stored) = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_corrections
             WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND id=$4",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project.as_uuid())
        .bind(&task.id)
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        Ok(stored)
    }

    async fn list_measurement_corrections(
        &self,
        scope: &TenantScope,
        report_id: Uuid,
    ) -> Result<Vec<MeasurementCorrection>, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let rows: Vec<Json<MeasurementCorrection>> = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_corrections
             WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND report_id=$4
             ORDER BY created_at DESC, id",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project.as_uuid())
        .bind(report_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        Ok(rows.into_iter().map(|Json(task)| task).collect())
    }

    async fn assess_correction(
        &self,
        scope: &TenantScope,
        key: AssessmentKey,
        timeout: Duration,
        assess: AssessOnce<'_>,
    ) -> Result<CorrectionAssessment, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let attempt = Uuid::new_v4();
        let mut delay = Duration::from_millis(100);
        // Release the connection before either awaiting the model or another caller.
        loop {
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            crate::set_local_scope(&mut tx, scope)
                .await
                .map_err(database_error)?;
            let won = sqlx::query(
                "INSERT INTO correction_assessments AS a
                    (operator_id,tenant_id,project_id,retest_report_id,correction_id,retest_target_id,attempt,lease_until)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,now() + $8 * interval '1 second')
                 ON CONFLICT (operator_id,tenant_id,project_id,retest_report_id,correction_id,retest_target_id)
                 DO UPDATE SET attempt = EXCLUDED.attempt, lease_until = EXCLUDED.lease_until
                 WHERE a.snapshot IS NULL AND a.lease_until <= now()",
            ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid())
                .bind(key.retest_report_id).bind(&key.correction_id).bind(key.retest_target_id)
                .bind(attempt).bind(timeout.as_secs_f64())
                .execute(&mut *tx).await.map_err(database_error)?.rows_affected() == 1;
            if won {
                tx.commit().await.map_err(database_error)?;
                break;
            }
            let saved: Option<Json<CorrectionAssessment>> = sqlx::query_scalar(
                "SELECT snapshot FROM correction_assessments WHERE operator_id=$1 AND tenant_id=$2
                 AND project_id=$3 AND retest_report_id=$4 AND correction_id=$5 AND retest_target_id=$6
                 AND snapshot IS NOT NULL",
            ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid())
                .bind(key.retest_report_id).bind(&key.correction_id).bind(key.retest_target_id)
                .fetch_optional(&mut *tx).await.map_err(database_error)?;
            tx.commit().await.map_err(database_error)?;
            if let Some(Json(saved)) = saved {
                return Ok(saved);
            }
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(2));
        }
        let result = assess.await.map(|finding| CorrectionAssessment {
            key,
            finding,
            assessed_at: Utc::now(),
        });
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        sqlx::query(
            "UPDATE correction_assessments SET snapshot=$5, attempt=NULL, lease_until=now()
             WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND attempt=$4 RETURNING 1",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project.as_uuid())
        .bind(attempt)
        .bind(result.as_ref().ok().map(Json))
        .fetch_one(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        result
    }

    async fn list_correction_assessments(
        &self,
        scope: &TenantScope,
        baseline: Option<Uuid>,
        retest_report_id: Uuid,
    ) -> Result<Vec<AssessmentEvidence>, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let rows: Vec<(Json<MeasurementCorrection>, Json<CorrectionAssessment>)> = sqlx::query_as(
            "SELECT c.snapshot, a.snapshot FROM correction_assessments a
             JOIN measurement_corrections c
               ON (a.operator_id, a.tenant_id, a.project_id, a.correction_id)
                = (c.operator_id, c.tenant_id, c.project_id, c.id)
             WHERE a.operator_id=$1 AND a.tenant_id=$2 AND a.project_id=$3
               AND ($4::uuid IS NULL OR c.report_id=$4) AND a.retest_report_id=$5
               AND a.snapshot IS NOT NULL ORDER BY c.created_at DESC, c.id, a.retest_target_id",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project.as_uuid())
        .bind(baseline)
        .bind(retest_report_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        Ok(rows
            .into_iter()
            .map(|(Json(correction), Json(assessment))| AssessmentEvidence {
                correction,
                assessment,
            })
            .collect())
    }

    async fn list_measurement_period_summaries(
        &self,
        scope: &TenantScope,
        question_set: Option<MeasurementReportQuestionSet>,
    ) -> Result<Vec<MeasurementPeriodReportSummary>, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let rows: Vec<MeasurementReportSummaryRow> = sqlx::query_as(
            "SELECT report_id,project_id,revision,correction_of,report_window_start_at,report_window_end_at,report_timezone,evidence_as_of,question_set_id,question_set_version_id FROM measurement_period_reports WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND question_set_id IS NOT DISTINCT FROM $4 AND question_set_version_id IS NOT DISTINCT FROM $5 ORDER BY report_window_end_at DESC,revision DESC,report_id",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid())
            .bind(question_set.as_ref().map(|selected| selected.question_set_id))
            .bind(question_set.as_ref().map(|selected| selected.question_set_version_id))
            .fetch_all(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        rows.into_iter().map(TryInto::try_into).collect()
    }

    async fn create_measurement_period(
        &self,
        scope: &TenantScope,
        snapshot: MeasurementPeriodReport,
    ) -> Result<MeasurementPeriodReport, AppError> {
        if scope.project_id != Some(snapshot.project_id) {
            return Err(AppError::forbidden("measurement report outside project"));
        }
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        // The project lock fences first-create and correction races across replicas.
        let project: Option<Uuid> = sqlx::query_scalar(
            "SELECT project_id FROM projects WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 FOR UPDATE",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid())
            .bind(snapshot.project_id.as_uuid()).fetch_optional(&mut *tx).await.map_err(database_error)?;
        if project.is_none() {
            return Err(AppError::not_found("project not found"));
        }
        let values: Vec<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_period_reports WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND report_window_start_at=$4 AND report_window_end_at=$5 AND report_timezone=$6 AND question_set_id IS NOT DISTINCT FROM $7 AND question_set_version_id IS NOT DISTINCT FROM $8 ORDER BY revision",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid())
            .bind(snapshot.project_id.as_uuid()).bind(snapshot.report_window_start_at)
            .bind(snapshot.report_window_end_at).bind(&snapshot.report_timezone)
            .bind(snapshot.question_set.as_ref().map(|selected| selected.question_set_id))
            .bind(snapshot.question_set.as_ref().map(|selected| selected.question_set_version_id))
            .fetch_all(&mut *tx).await.map_err(database_error)?;
        let rows = values
            .into_iter()
            .map(decode_measurement)
            .collect::<Result<Vec<_>, _>>()?;
        if let Some(row) = rows.iter().find(|row| {
            row.revision == snapshot.revision && row.correction_of == snapshot.correction_of
        }) {
            return Ok(row.clone());
        }
        validate_measurement_period_correction(&rows, &snapshot)?;
        let value = serde_json::to_value(&snapshot).map_err(|_| {
            AppError::new(ErrorCode::Internal, "cannot serialize measurement report")
        })?;
        sqlx::query(
            "INSERT INTO measurement_period_reports (report_id,operator_id,tenant_id,project_id,revision,correction_of,report_window_start_at,report_window_end_at,report_timezone,evidence_as_of,snapshot,question_set_id,question_set_version_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        ).bind(snapshot.report_id).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid())
            .bind(snapshot.project_id.as_uuid()).bind(snapshot.revision as i32).bind(snapshot.correction_of)
            .bind(snapshot.report_window_start_at).bind(snapshot.report_window_end_at)
            .bind(&snapshot.report_timezone).bind(snapshot.evidence_as_of).bind(value)
            .bind(snapshot.question_set.as_ref().map(|selected| selected.question_set_id))
            .bind(snapshot.question_set.as_ref().map(|selected| selected.question_set_version_id))
            .execute(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        Ok(snapshot)
    }

    async fn list_measurement_periods(
        &self,
        scope: &TenantScope,
        question_set: Option<geo_domain::MeasurementReportQuestionSet>,
    ) -> Result<Vec<MeasurementPeriodReport>, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let values: Vec<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_period_reports WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND question_set_id IS NOT DISTINCT FROM $4 AND question_set_version_id IS NOT DISTINCT FROM $5 ORDER BY report_window_end_at DESC,revision DESC,report_id",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid())
            .bind(question_set.as_ref().map(|selected| selected.question_set_id))
            .bind(question_set.as_ref().map(|selected| selected.question_set_version_id))
            .fetch_all(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        values.into_iter().map(decode_measurement).collect()
    }

    async fn list_measurement_periods_in_window(
        &self,
        scope: &TenantScope,
        question_set: Option<geo_domain::MeasurementReportQuestionSet>,
        window: &geo_domain::MeasurementPeriodWindow,
    ) -> Result<Vec<MeasurementPeriodReport>, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let values: Vec<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_period_reports WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND report_window_start_at=$4 AND report_window_end_at=$5 AND report_timezone=$6 AND question_set_id IS NOT DISTINCT FROM $7 AND question_set_version_id IS NOT DISTINCT FROM $8 ORDER BY revision",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid())
            .bind(window.start_at).bind(window.end_at).bind(&window.report_timezone)
            .bind(question_set.as_ref().map(|selected| selected.question_set_id))
            .bind(question_set.as_ref().map(|selected| selected.question_set_version_id))
            .fetch_all(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        values.into_iter().map(decode_measurement).collect()
    }

    async fn get_measurement_period(
        &self,
        scope: &TenantScope,
        report_id: Uuid,
    ) -> Result<MeasurementPeriodReport, AppError> {
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let value: Option<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM measurement_period_reports WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND report_id=$4",
        ).bind(scope.operator_id.as_uuid()).bind(scope.tenant_id.as_uuid()).bind(project.as_uuid()).bind(report_id)
            .fetch_optional(&mut *tx).await.map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        decode_measurement(
            value.ok_or_else(|| AppError::not_found("measurement report not found"))?,
        )
    }

    async fn create(
        &self,
        scope: &TenantScope,
        snapshot: ReportSnapshot,
    ) -> Result<ReportSnapshot, AppError> {
        if scope.project_id != Some(snapshot.project_id) {
            return Err(AppError::forbidden(
                "report project is outside tenant scope",
            ));
        }
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        // Serialize corrections/replay against the owning cycle without
        // holding an in-process lock (multiple API/worker replicas may reduce).
        let cycle: Option<Uuid> = sqlx::query_scalar(
            "SELECT cycle_id FROM optimization_cycles WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND cycle_id=$4 FOR UPDATE",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(snapshot.project_id.as_uuid())
        .bind(snapshot.cycle_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(database_error)?;
        if cycle.is_none() {
            return Err(AppError::not_found("report cycle was not found"));
        }
        let existing: Vec<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM report_snapshots WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND cycle_id=$4 AND report_window_start_at=$5 AND report_window_end_at=$6 ORDER BY revision",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(snapshot.project_id.as_uuid())
        .bind(snapshot.cycle_id)
        .bind(snapshot.report_window_start_at)
        .bind(snapshot.report_window_end_at)
        .fetch_all(&mut *tx)
        .await
        .map_err(database_error)?;
        let existing = existing
            .into_iter()
            .map(decode)
            .collect::<Result<Vec<_>, _>>()?;
        if let Some(previous) = existing
            .iter()
            .find(|item| item.report_id == snapshot.report_id)
        {
            if previous.input_hash != snapshot.input_hash
                || previous.correction_of != snapshot.correction_of
            {
                return Err(AppError::conflict("report revision inputs differ"));
            }
            return Ok(previous.clone());
        }
        validate_correction(&existing, &snapshot)?;
        let snapshot_json = serde_json::to_value(&snapshot)
            .map_err(|_| AppError::new(ErrorCode::Internal, "cannot serialize report"))?;
        let manifests_json = serde_json::to_value(&snapshot.input_manifest_versions)
            .map_err(|_| AppError::new(ErrorCode::Internal, "cannot serialize report manifests"))?;
        sqlx::query(
            "INSERT INTO report_snapshots (report_id,operator_id,tenant_id,project_id,cycle_id,revision,correction_of,report_window_start_at,report_window_end_at,cutoff_at,reducer_version,input_manifest_versions,input_hash,snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
        )
        .bind(snapshot.report_id)
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(snapshot.project_id.as_uuid())
        .bind(snapshot.cycle_id)
        .bind(i32::try_from(snapshot.revision).map_err(|_| AppError::invalid_request("revision exceeds supported range"))?)
        .bind(snapshot.correction_of)
        .bind(snapshot.report_window_start_at)
        .bind(snapshot.report_window_end_at)
        .bind(snapshot.cutoff_at)
        .bind(&snapshot.reducer_version)
        .bind(manifests_json)
        .bind(&snapshot.input_hash)
        .bind(snapshot_json)
        .execute(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        Ok(snapshot)
    }

    async fn list(
        &self,
        scope: &TenantScope,
        project_id: ProjectId,
    ) -> Result<Vec<ReportSnapshot>, AppError> {
        if scope.project_id != Some(project_id) {
            return Err(AppError::forbidden(
                "report project is outside tenant scope",
            ));
        }
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let rows: Vec<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM report_snapshots WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 ORDER BY report_window_end_at DESC, revision DESC",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project_id.as_uuid())
        .fetch_all(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        rows.into_iter().map(decode).collect()
    }

    async fn get(&self, scope: &TenantScope, report_id: Uuid) -> Result<ReportSnapshot, AppError> {
        let project_id = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        let mut tx = self.pool.begin().await.map_err(database_error)?;
        crate::set_local_scope(&mut tx, scope)
            .await
            .map_err(database_error)?;
        let row: Option<serde_json::Value> = sqlx::query_scalar(
            "SELECT snapshot FROM report_snapshots WHERE operator_id=$1 AND tenant_id=$2 AND project_id=$3 AND report_id=$4",
        )
        .bind(scope.operator_id.as_uuid())
        .bind(scope.tenant_id.as_uuid())
        .bind(project_id.as_uuid())
        .bind(report_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(database_error)?;
        tx.commit().await.map_err(database_error)?;
        decode(row.ok_or_else(|| AppError::not_found("report was not found"))?)
    }
}

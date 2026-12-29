use crate::{
    ApiError, AppState, AuthContext, ErrorResponse, RequestContext, api_error, channel_jobs,
    require_project_writer,
};
use axum::{
    Json,
    extract::{Extension, Path, Query, State},
};
use geo_domain::{
    AppError, CorrectionAssessment, CorrectionRequest, KnowledgePurpose, MeasurementCorrection,
    ProjectId, SourceState, TenantScope,
};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct Filter {
    report_id: Uuid,
}

#[derive(Deserialize)]
pub(crate) struct Comparison {
    report_id: Uuid,
    retest_report_id: Uuid,
}

#[utoipa::path(get, path="/api/v1/projects/{id}/measurement-corrections/assess",
    security(("sessionCookie"=[])), params(("id"=ProjectId,Path),("report_id"=Uuid,Query),("retest_report_id"=Uuid,Query)),
    responses((status=200,body=[CorrectionAssessment]),(status=404,body=ErrorResponse)))]
pub(crate) async fn assessments(
    State(state): State<AppState>,
    Path(id): Path<ProjectId>,
    Query(pair): Query<Comparison>,
    Extension(tenant): Extension<TenantScope>,
    Extension(context): Extension<RequestContext>,
) -> Result<Json<Vec<CorrectionAssessment>>, ApiError> {
    async {
        let scope = channel_jobs::scope(&state, &tenant, id).await?;
        state
            .report_repository
            .list_correction_assessments(&scope, Some(pair.report_id), pair.retest_report_id)
            .await
            .map(|rows| rows.into_iter().map(|row| row.assessment).collect())
    }
    .await
    .map(Json)
    .map_err(|error| api_error(error, context.request_id))
}

#[utoipa::path(get, path="/api/v1/projects/{id}/measurement-corrections",
    security(("sessionCookie"=[])), params(("id"=ProjectId,Path),("report_id"=Uuid,Query)),
    responses((status=200,body=[MeasurementCorrection]),(status=404,body=ErrorResponse)))]
pub(crate) async fn list(
    State(state): State<AppState>,
    Path(id): Path<ProjectId>,
    Query(query): Query<Filter>,
    Extension(tenant): Extension<TenantScope>,
    Extension(context): Extension<RequestContext>,
) -> Result<Json<Vec<MeasurementCorrection>>, ApiError> {
    async {
        let scope = channel_jobs::scope(&state, &tenant, id).await?;
        state
            .report_repository
            .list_measurement_corrections(&scope, query.report_id)
            .await
    }
    .await
    .map(Json)
    .map_err(|error| api_error(error, context.request_id))
}

#[utoipa::path(post, path="/api/v1/projects/{id}/measurement-corrections",
    security(("sessionCookie"=[])), params(("id"=ProjectId,Path)), request_body=CorrectionRequest,
    responses((status=200,body=MeasurementCorrection),(status=403,body=ErrorResponse)))]
pub(crate) async fn save(
    State(state): State<AppState>,
    Path(id): Path<ProjectId>,
    Extension(auth): Extension<AuthContext>,
    Extension(context): Extension<RequestContext>,
    Json(request): Json<CorrectionRequest>,
) -> Result<Json<MeasurementCorrection>, ApiError> {
    async {
        require_project_writer(&auth)?;
        let scope = channel_jobs::scope(&state, &auth.scope, id).await?;
        state.save_correction(&scope, request).await
    }
    .await
    .map(Json)
    .map_err(|error| api_error(error, context.request_id))
}

impl AppState {
    pub(crate) async fn save_correction(
        &self,
        scope: &TenantScope,
        request: CorrectionRequest,
    ) -> Result<MeasurementCorrection, AppError> {
        let report = self
            .report_repository
            .get_measurement_period(scope, request.report_id)
            .await?;
        let knowledge = &self.knowledge_repository;
        let source = knowledge
            .get_source(scope, request.source_id)
            .await?
            .filter(|s| {
                s.state == SourceState::Active
                    && s.purpose == KnowledgePurpose::Public
                    && s.current_version_id == Some(request.source_version_id)
            })
            .ok_or_else(|| AppError::not_found("current public source not found"))?;
        let content = knowledge
            .get_source_version_content(scope, request.source_id, request.source_version_id)
            .await?
            .ok_or_else(|| AppError::not_found("source text not found"))?;
        let task = request.resolve(&report, source.name, &content.text)?;
        self.report_repository
            .save_measurement_correction(scope, task)
            .await
    }
}

//! Saved-source interpretation. This service cannot send a consumer question,
//! modify the original measurement, or grant remote cleanup authority.
use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    middleware,
    routing::get,
};
use chrono::{DateTime, Utc};
use geo_domain::{
    AppError, ChannelJobRepository, ChannelTargetInput, ChannelTargetView,
    ObservationAnalysisOutcome, ObservationAnalysisRepository, ObservationAnalysisRequest,
    ObservationAnalysisResult, ObservationAnalysisRevision, ObservationAnalysisSource,
    ObservationAnalysisState, ObservationCaptureRepository, ObservationExtractionIntent,
    ObservationExtractionRepository, ObservationExtractionResponseDisposition,
    ObservationExtractionState, ObservationExtractionStatus, ProjectId, TenantScope,
    observation_analysis_source_json, sha256_hex,
};
use geo_provider::diagnostics::{ModelPhase, ModelPhaseTimer};
#[cfg(test)]
use geo_worker::ModelCompletionRequest;
use geo_worker::{HostOpError, HostOpErrorCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    ApiError, AppState, AuthContext, EXTRACTION_POLICY_VERSION, ProjectConfiguredModelBridge,
    RequestContext, api_error,
};

use geo_domain::{
    OBSERVATION_PARSER_VERSION as PARSER_VERSION, OBSERVATION_PROMPT_VERSION as PROMPT_VERSION,
};
const AUTOMATIC_KEY_PREFIX: &str = "automatic:observation-extraction:";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnalyzeSavedSource {
    pub idempotency_key: String,
    pub capture_id: Option<Uuid>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SavedSource {
    pub source: ObservationAnalysisSource,
    pub source_sha256: String,
    pub observed_at: DateTime<Utc>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PageQuery {
    after: Option<Uuid>,
    limit: Option<usize>,
    tenant_id: Option<String>,
    project_id: Option<ProjectId>,
}

#[derive(Serialize)]
pub(crate) struct AnalysisPage {
    sources: Vec<SavedSource>,
    items: Vec<ObservationAnalysisRevision>,
    next_after: Option<Uuid>,
    extraction: Option<ObservationExtractionStatus>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroundingResult {
    pub candidate_json: Option<String>,
    pub outcome: ObservationAnalysisOutcome,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreparedObservationPrompt {
    pub prompt: String,
    pub source_sha256: String,
    pub prompt_version: String,
    pub parser_version: String,
}

#[derive(Clone, Copy, Serialize)]
pub struct ObservationInput<'a> {
    pub source_json: &'a str,
    pub source_sha256: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question: Option<&'a str>,
    pub prompt_version: &'a str,
    pub parser_version: &'a str,
}

#[async_trait::async_trait]
pub trait SavedObservationGrounder: Send + Sync {
    async fn prepare(
        &self,
        input: ObservationInput<'_>,
    ) -> Result<PreparedObservationPrompt, AppError>;

    async fn ground(
        &self,
        input: ObservationInput<'_>,
        candidate: &str,
        protocol: Value,
    ) -> Result<GroundingResult, AppError>;
}

/// Service-only prompt preparation and validation through the existing JS adapter.
/// No browser session, credentials or model configuration enter this request.
#[derive(Clone)]
pub struct HttpSavedObservationGrounder {
    client: reqwest::Client,
    base_url: String,
    token: String,
}

impl HttpSavedObservationGrounder {
    pub fn new(base_url: &str, token: &str) -> Result<Self, AppError> {
        let url = reqwest::Url::parse(base_url)
            .map_err(|_| AppError::invalid_request("invalid grounding service configuration"))?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || token.is_empty()
        {
            return Err(AppError::invalid_request(
                "invalid grounding service configuration",
            ));
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| AppError::capability_missing("grounding service unavailable"))?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').into(),
            token: token.into(),
        })
    }
}

#[async_trait::async_trait]
impl SavedObservationGrounder for HttpSavedObservationGrounder {
    async fn prepare(
        &self,
        input: ObservationInput<'_>,
    ) -> Result<PreparedObservationPrompt, AppError> {
        let unavailable =
            || AppError::capability_missing("saved observation prompt preparation unavailable");
        let mut response = self
            .client
            .post(format!("{}/v1/observation-analyses/prepare", self.base_url))
            .bearer_auth(&self.token)
            .json(&input)
            .send()
            .await
            .map_err(|_| unavailable())?;
        if response.status() != StatusCode::OK {
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            // JSON escaping can expand the bounded UTF-8 prompt sixfold.
            if bytes.len() + chunk.len() > 9_010_000 {
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| unavailable())
    }

    async fn ground(
        &self,
        input: ObservationInput<'_>,
        candidate: &str,
        protocol: Value,
    ) -> Result<GroundingResult, AppError> {
        #[derive(Serialize)]
        struct Candidate<'a> {
            #[serde(flatten)]
            input: ObservationInput<'a>,
            candidate_json: &'a str,
            protocol: Value,
        }
        let unavailable =
            || AppError::capability_missing("saved observation grounding unavailable");
        let mut response = self
            .client
            .post(format!("{}/v1/observation-analyses/ground", self.base_url))
            .bearer_auth(&self.token)
            .json(&Candidate {
                input,
                candidate_json: candidate,
                protocol,
            })
            .send()
            .await
            .map_err(|_| unavailable())?;
        if response.status() != StatusCode::OK {
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if bytes.len() + chunk.len() > 3_000_000 {
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| unavailable())
    }
}

#[derive(Clone)]
pub struct ObservationAnalysisService {
    repository: Arc<dyn ObservationAnalysisRepository>,
    extraction_repository: Option<Arc<dyn ObservationExtractionRepository>>,
    extraction_wake: Option<Arc<tokio::sync::Notify>>,
    jobs: Arc<dyn ChannelJobRepository>,
    captures: Arc<dyn ObservationCaptureRepository>,
    #[cfg(test)]
    model: Arc<ProjectConfiguredModelBridge>,
    grounder: Arc<dyn SavedObservationGrounder>,
}

fn adhoc_question(target: &ChannelTargetView) -> Option<&str> {
    match &target.target.input {
        ChannelTargetInput::Measure {
            question,
            question_binding: None,
            ..
        } => Some(question),
        _ => None,
    }
}

#[async_trait::async_trait]
impl crate::observation_extraction::ObservationExtractionContinuation
    for ObservationAnalysisService
{
    async fn manual_source(
        &self,
        scope: &TenantScope,
        intent: &ObservationExtractionIntent,
    ) -> Result<(String, Option<String>), AppError> {
        let (_, target, source) = self.manual_source(scope, intent).await?;
        Ok((source, adhoc_question(&target).map(str::to_owned)))
    }

    async fn question(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
    ) -> Result<Option<String>, AppError> {
        Ok(adhoc_question(&self.jobs.get_target(scope, target_id).await?).map(str::to_owned))
    }

    async fn continue_response(
        &self,
        scope: &TenantScope,
        intent: &ObservationExtractionIntent,
    ) -> Result<Option<ObservationAnalysisResult>, AppError> {
        if intent.request.manual_revision_id.is_some() {
            return self
                .interpret_manual_response(scope, intent)
                .await
                .map(Some);
        }
        Ok(self
            .project_extraction_response(scope, intent)
            .await?
            .and_then(|revision| revision.result))
    }
}

impl ObservationAnalysisService {
    pub fn new(
        repository: Arc<dyn ObservationAnalysisRepository>,
        jobs: Arc<dyn ChannelJobRepository>,
        captures: Arc<dyn ObservationCaptureRepository>,
        _model: ProjectConfiguredModelBridge,
        grounder: Arc<dyn SavedObservationGrounder>,
    ) -> Self {
        Self {
            repository,
            extraction_repository: None,
            extraction_wake: None,
            jobs,
            captures,
            #[cfg(test)]
            model: Arc::new(_model),
            grounder,
        }
    }

    pub fn with_extraction_repository(
        mut self,
        repository: Arc<dyn ObservationExtractionRepository>,
    ) -> Self {
        self.extraction_repository = Some(repository);
        self
    }

    /// Wake the existing dispatcher after durable admission. The periodic scan
    /// remains the recovery path if this process exits before notification.
    pub fn with_extraction_dispatcher(
        mut self,
        dispatcher: &crate::ObservationExtractionService,
    ) -> Self {
        self.extraction_wake = Some(dispatcher.wake_handle());
        self
    }

    fn request(
        target_id: Uuid,
        attempt_id: Uuid,
        source: SavedSource,
    ) -> ObservationAnalysisRequest {
        ObservationAnalysisRequest {
            revision_id: Uuid::new_v4(),
            target_id,
            attempt_id,
            source: source.source,
            source_sha256: source.source_sha256,
            observed_at: source.observed_at,
            prompt_version: PROMPT_VERSION.into(),
            parser_version: PARSER_VERSION.into(),
        }
    }

    async fn sources(
        &self,
        scope: &TenantScope,
        target: &ChannelTargetView,
        attempt_id: Uuid,
    ) -> Result<Vec<SavedSource>, AppError> {
        let target_id = target.target.target_id;
        let attempt = target
            .attempts
            .iter()
            .find(|a| a.attempt_id == attempt_id)
            .ok_or_else(|| AppError::not_found("measurement attempt not found"))?;
        let mut sources = Vec::new();
        for capture in self
            .captures
            .list_sources_for_attempt(scope, target_id, attempt_id)
            .await?
        {
            {
                let source = SavedSource {
                    source: ObservationAnalysisSource::Capture {
                        capture_id: capture.capture_id,
                    },
                    source_sha256: capture.source_sha256.clone(),
                    observed_at: capture.observed_at,
                };
                let request = Self::request(target_id, attempt_id, source.clone());
                if observation_analysis_source_json(scope, &request, target, Some(&capture)).is_ok()
                {
                    sources.push(source);
                }
            }
        }
        if let Some(outcome) = &attempt.outcome {
            for (index, evidence) in outcome.runner_evidence.iter().enumerate() {
                let Some(digest) = evidence["source_sha256"].as_str() else {
                    continue;
                };
                let observed_at = match evidence.get("observed_at") {
                    Some(value) => match serde_json::from_value(value.clone()) {
                        Ok(at) => at,
                        Err(_) => continue,
                    },
                    None => outcome.occurred_at,
                };
                let source = SavedSource {
                    source: ObservationAnalysisSource::AttemptEvidence {
                        evidence_index: index as u32,
                    },
                    source_sha256: digest.into(),
                    observed_at,
                };
                let request = Self::request(target_id, attempt_id, source.clone());
                if observation_analysis_source_json(scope, &request, target, None).is_ok()
                    && !sources
                        .iter()
                        .any(|prior| prior.source_sha256 == source.source_sha256)
                {
                    sources.push(source);
                }
            }
        }
        Ok(sources)
    }

    pub async fn submit(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        input: AnalyzeSavedSource,
    ) -> Result<ObservationAnalysisRevision, AppError> {
        if input.idempotency_key.starts_with(AUTOMATIC_KEY_PREFIX) {
            return Err(AppError::invalid_request(
                "reserved analysis submission key",
            ));
        }
        let target = self.jobs.get_target(scope, target_id).await?;
        let source = self.sources(scope, &target, attempt_id).await?.into_iter()
            .find(|source| input.capture_id.is_none_or(|id| matches!(source.source, ObservationAnalysisSource::Capture { capture_id } if capture_id == id)))
            .ok_or_else(|| AppError::conflict("no saved source available for analysis"))?;
        let request = Self::request(target_id, attempt_id, source);
        let digest = sha256_hex(
            &serde_json::to_vec(&(
                target_id,
                attempt_id,
                &request.source,
                &request.source_sha256,
                request.observed_at,
                PROMPT_VERSION,
                PARSER_VERSION,
            ))
            .map_err(|_| AppError::invalid_request("invalid analysis request"))?,
        );
        let admission = self
            .extraction_repository
            .as_ref()
            .ok_or_else(|| AppError::capability_missing("durable analysis unavailable"))?
            .admit_manual(scope, &input.idempotency_key, &digest, request, Utc::now())
            .await?;
        if let Some(wake) = &self.extraction_wake {
            wake.notify_one();
        }
        Ok(admission.revision)
    }

    /// Recover admission only for sources that have not already been handled.
    /// Explicit reanalysis remains a separate manual admission.
    pub(crate) async fn needs_source_extraction(
        &self,
        scope: &TenantScope,
        capture: &geo_domain::ObservationCaptureSource,
    ) -> Result<bool, AppError> {
        let mut target = self.jobs.get_target(scope, capture.target_id).await?;
        target
            .attempts
            .retain(|attempt| attempt.attempt_id == capture.attempt_id);
        if !target
            .attempts
            .first()
            .is_some_and(|attempt| attempt.outcome.is_some() && attempt.received_at.is_some())
        {
            return Ok(false);
        }
        if geo_domain::effective_observation(
            &target,
            &[],
            Utc::now(),
            crate::citation_insights::accepted_live_search,
        )
        .is_some()
        {
            return Ok(false);
        }
        let mut after = None;
        loop {
            let revisions = self
                .repository
                .list_for_attempt(scope, capture.target_id, capture.attempt_id, after, 100)
                .await?;
            for revision in &revisions {
                // Unresolved manual inference blocks automatic admission for
                // the whole attempt, even when it uses another saved source.
                if revision.blocks_automatic_admission() {
                    return Ok(false);
                }
                if revision.state == ObservationAnalysisState::Completed
                    && revision.request.source_sha256 == capture.source_sha256
                    && revision.request.observed_at == capture.observed_at
                    && match revision.request.source {
                        ObservationAnalysisSource::Capture { capture_id } => {
                            capture_id == capture.capture_id
                        }
                        ObservationAnalysisSource::AttemptEvidence { .. } => true,
                    }
                    && observation_analysis_source_json(
                        scope,
                        &revision.request,
                        &target,
                        Some(capture),
                    )
                    .is_ok()
                {
                    return Ok(false);
                }
            }
            if revisions.len() < 100 {
                return Ok(true);
            }
            after = revisions
                .last()
                .map(|revision| revision.request.revision_id);
        }
    }

    async fn manual_source(
        &self,
        scope: &TenantScope,
        intent: &ObservationExtractionIntent,
    ) -> Result<(ObservationAnalysisRequest, ChannelTargetView, String), AppError> {
        if intent.intent_id.is_nil()
            || intent.request.intent_key(scope)? != intent.intent_key
            || intent.request.policy_version != EXTRACTION_POLICY_VERSION
            || !supported_versions(
                &intent.request.prompt_version,
                &intent.request.parser_version,
            )
        {
            return Err(AppError::conflict("manual extraction binding differs"));
        }
        let revision = self
            .repository
            .get(
                scope,
                intent
                    .request
                    .manual_revision_id
                    .ok_or_else(|| AppError::conflict("manual revision required"))?,
            )
            .await?
            .ok_or_else(|| AppError::not_found("manual revision not found"))?;
        let request = revision.request;
        let source_matches = match request.source {
            ObservationAnalysisSource::Capture { capture_id } => {
                intent.request.source_capture_id == Some(capture_id)
                    && intent.request.source_evidence_index.is_none()
            }
            ObservationAnalysisSource::AttemptEvidence { evidence_index } => {
                intent.request.source_capture_id.is_none()
                    && intent.request.source_evidence_index == Some(evidence_index)
            }
        };
        if !source_matches
            || request.target_id != intent.request.target_id
            || request.attempt_id != intent.request.attempt_id
            || request.source_sha256 != intent.request.source_sha256
            || request.prompt_version != intent.request.prompt_version
            || request.parser_version != intent.request.parser_version
        {
            return Err(AppError::conflict("manual extraction binding differs"));
        }
        let target = self.jobs.get_target(scope, request.target_id).await?;
        let capture = match request.source {
            ObservationAnalysisSource::Capture { capture_id } => {
                self.captures.get_source(scope, capture_id).await?
            }
            ObservationAnalysisSource::AttemptEvidence { .. } => None,
        };
        let source = observation_analysis_source_json(scope, &request, &target, capture.as_ref())?;
        Ok((request, target, source))
    }

    pub(crate) async fn interpret_manual_response(
        &self,
        scope: &TenantScope,
        intent: &ObservationExtractionIntent,
    ) -> Result<ObservationAnalysisResult, AppError> {
        if !matches!(
            intent.state,
            ObservationExtractionState::ResponseReceived | ObservationExtractionState::Completed
        ) || intent.response_received_at.is_none_or(|received| {
            received > Utc::now()
                || intent
                    .started_at
                    .is_none_or(|started| started < intent.created_at || received < started)
        }) {
            return Err(AppError::conflict("extraction response time differs"));
        }
        let (request, target, source) = self.manual_source(scope, intent).await?;
        let response = intent
            .response
            .as_ref()
            .ok_or_else(|| AppError::conflict("extraction response required"))?;
        response.validate()?;
        self.interpret_response(&request, &target, &source, response, true)
            .await
    }

    /// Continue only a received durable response. This method never invokes the
    /// model or changes measurement/cleanup evidence. A live attempt without its
    /// terminal receipt is deferred so the saved response can be retried later.
    pub async fn project_extraction_response(
        &self,
        scope: &TenantScope,
        intent: &ObservationExtractionIntent,
    ) -> Result<Option<ObservationAnalysisRevision>, AppError> {
        if intent.intent_id.is_nil()
            || intent.request.manual_revision_id.is_some()
            || intent.request.intent_key(scope)? != intent.intent_key
            || intent.request.policy_version != EXTRACTION_POLICY_VERSION
            || !matches!(
                intent.state,
                ObservationExtractionState::ResponseReceived
                    | ObservationExtractionState::Completed
            )
            || !supported_versions(
                &intent.request.prompt_version,
                &intent.request.parser_version,
            )
        {
            return Err(AppError::conflict("extraction projection binding differs"));
        }
        let response = intent
            .response
            .as_ref()
            .ok_or_else(|| AppError::conflict("extraction response required"))?;
        response.validate()?;
        let received_at = intent
            .response_received_at
            .filter(|at| {
                intent
                    .started_at
                    .is_some_and(|started| started >= intent.created_at && *at >= started)
                    && *at <= Utc::now()
            })
            .ok_or_else(|| AppError::conflict("extraction response time differs"))?;
        let target = self
            .jobs
            .get_target(scope, intent.request.target_id)
            .await?;
        let capture = self
            .captures
            .get_source(
                scope,
                intent
                    .request
                    .source_capture_id
                    .ok_or_else(|| AppError::conflict("automatic capture required"))?,
            )
            .await?
            .ok_or_else(|| AppError::not_found("extraction source capture not found"))?;
        intent.request.validate_source(scope, &capture)?;
        let request = ObservationAnalysisRequest {
            revision_id: intent.intent_id,
            target_id: intent.request.target_id,
            attempt_id: intent.request.attempt_id,
            source: ObservationAnalysisSource::Capture {
                capture_id: intent
                    .request
                    .source_capture_id
                    .ok_or_else(|| AppError::conflict("automatic capture required"))?,
            },
            source_sha256: intent.request.source_sha256.clone(),
            observed_at: capture.observed_at,
            prompt_version: intent.request.prompt_version.clone(),
            parser_version: intent.request.parser_version.clone(),
        };
        let attempt = target
            .attempts
            .iter()
            .find(|attempt| attempt.attempt_id == request.attempt_id)
            .ok_or_else(|| AppError::not_found("measurement attempt not found"))?;
        if attempt.outcome.is_none() || attempt.received_at.is_none() {
            return Ok(None);
        }
        let source = observation_analysis_source_json(scope, &request, &target, Some(&capture))?;
        let digest = sha256_hex(
            &serde_json::to_vec(&(
                "observation-extraction-projection.v1",
                scope,
                &intent.request,
                &intent.intent_key,
                response,
                received_at,
            ))
            .map_err(|_| AppError::invalid_request("invalid extraction projection"))?,
        );
        if let Some(prior) = self.repository.get(scope, intent.intent_id).await? {
            if prior.request_digest != digest
                || !prior.request.same_input(&request)
                || prior.state != ObservationAnalysisState::Completed
                || prior.result.as_ref().is_none_or(|result| {
                    result.actual_model.as_ref() != Some(&response.actual_model)
                        || result.config_revision != response.config_revision
                        || result.prompt_tokens != response.prompt_tokens
                        || result.completion_tokens != response.completion_tokens
                })
            {
                return Err(AppError::conflict("extraction projection already differs"));
            }
            return Ok(Some(prior));
        }
        let result = self
            .interpret_response(&request, &target, &source, response, false)
            .await?;
        let key = format!("{AUTOMATIC_KEY_PREFIX}{}", intent.intent_key);
        self.repository
            .project_response(scope, &key, &digest, request, result, Utc::now())
            .await
            .map(Some)
    }

    async fn interpret_response(
        &self,
        request: &ObservationAnalysisRequest,
        target: &ChannelTargetView,
        source: &str,
        response: &geo_domain::ObservationExtractionResponse,
        manual: bool,
    ) -> Result<ObservationAnalysisResult, AppError> {
        let ChannelTargetInput::Measure {
            provider,
            model,
            surface,
            search_mode,
            protocol_version,
            market,
            language,
            ..
        } = &target.target.input
        else {
            return Err(AppError::invalid_request("measurement required"));
        };
        let protocol = json!({"provider":provider,"model":model,"surface":surface,"search_mode":search_mode,
            "protocol_version":protocol_version,"market":market,"language":language});
        let reason = if response.model_text.len() > 150_000 {
            Some("model_output_too_large")
        } else {
            match response.disposition {
                ObservationExtractionResponseDisposition::Incomplete => {
                    Some("model_output_incomplete")
                }
                ObservationExtractionResponseDisposition::ToolCalls => {
                    Some("model_output_tool_calls")
                }
                ObservationExtractionResponseDisposition::UnexpectedFinish => {
                    Some("model_output_invalid")
                }
                ObservationExtractionResponseDisposition::Complete => None,
            }
        };
        let mut result = ObservationAnalysisResult {
            config_revision: response.config_revision,
            actual_model: Some(response.actual_model.clone()),
            candidate_json: None,
            outcome: ObservationAnalysisOutcome::Unverified {
                reason: reason.unwrap_or("model_output_invalid").into(),
            },
            prompt_tokens: response.prompt_tokens,
            completion_tokens: response.completion_tokens,
        };
        if reason.is_none() {
            let phase = ModelPhaseTimer::start(ModelPhase::Grounding);
            let grounded = self
                .grounder
                .ground(
                    ObservationInput {
                        source_json: source,
                        source_sha256: &request.source_sha256,
                        question: adhoc_question(target),
                        prompt_version: &request.prompt_version,
                        parser_version: &request.parser_version,
                    },
                    &response.model_text,
                    protocol.clone(),
                )
                .await;
            phase.finish(grounded.is_ok());
            // A transient grounding error leaves the durable response available
            // and creates no partial analysis revision or new inference.
            let grounded = grounded?;
            result.candidate_json = grounded.candidate_json;
            result.outcome = match grounded.outcome {
                ObservationAnalysisOutcome::Failed { code } if !manual => {
                    ObservationAnalysisOutcome::Unverified { reason: code }
                }
                outcome => outcome,
            };
            let audit_matches = match &result.outcome {
                ObservationAnalysisOutcome::Grounded { audit, .. } => {
                    audit["kind"] == "observation_extraction"
                        && audit["method"] == "llm_grounded"
                        && audit["source_sha256"] == request.source_sha256
                        && audit["prompt_version"] == request.prompt_version
                        && audit["protocol"] == protocol
                }
                _ => true,
            };
            if !audit_matches || result.validate().is_err() {
                result.candidate_json = None;
                result.outcome = if manual {
                    ObservationAnalysisOutcome::Failed {
                        code: "analysis_result_invalid".into(),
                    }
                } else {
                    ObservationAnalysisOutcome::Unverified {
                        reason: "analysis_result_invalid".into(),
                    }
                };
            }
        }
        result.validate()?;
        Ok(result)
    }

    #[cfg(test)]
    #[tracing::instrument(name = "saved_observation_analysis", skip_all, fields(call_id = %Uuid::new_v4()))]
    pub async fn execute(&self, scope: &TenantScope, revision_id: Uuid) -> Result<(), AppError> {
        if let Some(repository) = &self.extraction_repository {
            let mut after = None;
            loop {
                let items = repository.scan_ready(Utc::now(), after, 100).await?;
                for item in &items {
                    after = Some(item.intent_id);
                    if &item.scope == scope
                        && let Some(intent) = repository.get(scope, item.intent_id).await?
                        && intent.request.manual_revision_id == Some(revision_id)
                    {
                        let dispatched =
                            crate::observation_extraction::ObservationExtractionService::new(
                                repository.clone(),
                                self.captures.clone(),
                                self.model.clone(),
                                self.grounder.clone(),
                            )
                            .with_continuation(Arc::new(self.clone()))
                            .dispatch(scope, intent.intent_id)
                            .await;
                        if self
                            .repository
                            .get(scope, revision_id)
                            .await?
                            .is_some_and(|revision| revision.result.is_some())
                        {
                            return Ok(());
                        }
                        return dispatched;
                    }
                }
                if items.len() < 100 {
                    break;
                }
            }
        }
        Ok(())
    }
}

fn supported_versions(prompt: &str, parser: &str) -> bool {
    (prompt, parser) == (PROMPT_VERSION, PARSER_VERSION)
}

pub(crate) fn model_failure_code(error: &HostOpError) -> &'static str {
    match error.code {
        HostOpErrorCode::InvalidRequest => "model_request_invalid",
        HostOpErrorCode::CapabilityMissing => "model_unconfigured",
        HostOpErrorCode::Denied => "model_access_denied",
        HostOpErrorCode::BudgetExceeded => "model_budget_exceeded",
        HostOpErrorCode::DeadlineExceeded => "model_timeout",
        HostOpErrorCode::Cancelled => "model_cancelled",
        HostOpErrorCode::Failed => {
            if let Some(status) = error
                .message
                .strip_prefix("model provider returned HTTP status ")
                .and_then(|status| status.parse::<u16>().ok())
            {
                return match status {
                    401 => "model_http_unauthorized",
                    403 => "model_http_forbidden",
                    408 | 504 => "model_http_timeout",
                    429 => "model_http_rate_limited",
                    500..=599 => "model_http_server_error",
                    _ => "model_http_rejected",
                };
            }
            match error.message.as_str() {
                "HTTP request failed"
                | "HTTP response failed"
                | "HTTP client initialization failed" => "model_transport_failed",
                "provider response exceeds the size limit" | "provider response is too large" => {
                    "model_response_too_large"
                }
                "project model settings unavailable" => "model_settings_unavailable",
                "response is missing id"
                | "response is missing model"
                | "response is missing choices"
                | "response is missing message"
                | "response contains malformed tool_calls"
                | "response contains empty tool_calls"
                | "response repeats a tool call id"
                | "response is missing text content"
                | "response has neither answer content nor tool calls"
                | "response is missing usage"
                | "usage is missing prompt_tokens"
                | "usage is missing completion_tokens"
                | "usage is missing total_tokens"
                | "provider response is not UTF-8" => "model_response_invalid",
                message if message.starts_with("invalid JSON:") => "model_response_invalid",
                _ => "model_failed",
            }
        }
        _ => "model_failed",
    }
}

pub(crate) fn failed(code: &str) -> ObservationAnalysisResult {
    ObservationAnalysisResult {
        config_revision: None,
        actual_model: None,
        candidate_json: None,
        outcome: ObservationAnalysisOutcome::Failed { code: code.into() },
        prompt_tokens: 0,
        completion_tokens: 0,
    }
}

fn service(state: &AppState) -> Result<&ObservationAnalysisService, AppError> {
    state
        .observation_analysis
        .as_ref()
        .ok_or_else(|| AppError::capability_missing("saved source analysis unavailable"))
}

async fn submit(
    State(state): State<AppState>,
    Path((project_id, target_id, attempt_id)): Path<(ProjectId, Uuid, Uuid)>,
    Extension(tenant): Extension<TenantScope>,
    Extension(auth): Extension<AuthContext>,
    Extension(context): Extension<RequestContext>,
    Json(input): Json<AnalyzeSavedSource>,
) -> Result<(StatusCode, Json<ObservationAnalysisRevision>), ApiError> {
    let map = |e| api_error(e, context.request_id);
    crate::require_project_writer(&auth).map_err(map)?;
    let scope = crate::channel_jobs::scope(&state, &tenant, project_id)
        .await
        .map_err(map)?;
    let service = service(&state).map_err(map)?.clone();
    let revision = service
        .submit(&scope, target_id, attempt_id, input)
        .await
        .map_err(map)?;
    Ok((StatusCode::ACCEPTED, Json(revision)))
}

async fn list(
    State(state): State<AppState>,
    Path((project_id, target_id, attempt_id)): Path<(ProjectId, Uuid, Uuid)>,
    Query(query): Query<PageQuery>,
    Extension(tenant): Extension<TenantScope>,
    Extension(context): Extension<RequestContext>,
) -> Result<Json<AnalysisPage>, ApiError> {
    let map = |e| api_error(e, context.request_id);
    let scope = crate::channel_jobs::scope(&state, &tenant, project_id)
        .await
        .map_err(map)?;
    let service = service(&state).map_err(map)?;
    let target = service
        .jobs
        .get_target(&scope, target_id)
        .await
        .map_err(map)?;
    let sources = service
        .sources(&scope, &target, attempt_id)
        .await
        .map_err(map)?;
    let limit = query.limit.unwrap_or(20);
    let _ = (query.tenant_id, query.project_id);
    if !(1..=99).contains(&limit) {
        return Err(map(AppError::invalid_request("limit must be 1 to 99")));
    }
    // Projection is committed before an automatic task becomes completed.
    // Read task status first, so a concurrent completion cannot stop polling
    // while hiding the analysis version committed by that same completion.
    let extraction = match &service.extraction_repository {
        Some(repository) => repository
            .status_for_attempt(&scope, target_id, attempt_id)
            .await
            .map_err(map)?,
        None => None,
    };
    let mut items = service
        .repository
        .list_for_attempt(&scope, target_id, attempt_id, query.after, limit + 1)
        .await
        .map_err(map)?;
    let more = items.len() > limit;
    items.truncate(limit);
    let next_after = if more {
        items.last().map(|revision| revision.request.revision_id)
    } else {
        None
    };
    Ok(Json(AnalysisPage {
        sources,
        items,
        next_after,
        extraction,
    }))
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/projects/{project_id}/channel-targets/{target_id}/attempts/{attempt_id}/analyses",
            get(list).post(submit),
        )
        .layer(middleware::from_fn(crate::csrf_origin_from_request))
        .layer(middleware::from_fn(crate::auth_scope_from_request))
        .layer(middleware::from_fn(crate::no_store_middleware))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ModelProviderBridge, ProjectAiSettingsService};
    use axum::{
        body::{Body, to_bytes},
        http::{Request, header::SET_COOKIE},
    };
    use geo_domain::{
        ChannelOutcome, ChannelOutcomeStatus, ChannelTarget, DEVELOPMENT_OPERATOR_ID,
        DEVELOPMENT_TENANT_ID, MemoryObservationAnalysisRepository,
        MemoryObservationCaptureRepository, MemoryObservationExtractionRepository,
        ObservationCaptureInput, ObservationCaptureSnapshot, ObservationExtractionRequest,
        ObservationExtractionResponse, ObservationProviderIdentity, ProjectCreate, ProjectSettings,
        StandaloneMeasurementPlan,
    };
    use geo_worker::{HostOpError, ModelCompletion};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tower::ServiceExt;

    #[tokio::test]
    async fn http_preparation_uses_existing_authenticated_adapter_and_exact_source() {
        let source = r#"{"messages":[{"text":"synthetic answer"}]}"#;
        let digest = sha256_hex(source.as_bytes());
        let expected = json!({
            "source_json": source,
            "source_sha256": digest,
            "question": "Synthetic question?",
            "prompt_version": PROMPT_VERSION,
            "parser_version": PARSER_VERSION,
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new().route(
            "/v1/observation-analyses/prepare",
            axum::routing::post(
                move |headers: axum::http::HeaderMap, Json(body): Json<Value>| {
                    let expected = expected.clone();
                    async move {
                        assert_eq!(
                            headers[axum::http::header::AUTHORIZATION],
                            "Bearer synthetic-service-token"
                        );
                        assert_eq!(body, expected);
                        Json(json!({
                            "prompt": "synthetic prepared observation prompt\r\n",
                            "source_sha256": body["source_sha256"],
                            "prompt_version": body["prompt_version"],
                            "parser_version": body["parser_version"],
                        }))
                    }
                },
            ),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let grounder = HttpSavedObservationGrounder::new(
            &format!("http://{address}/"),
            "synthetic-service-token",
        )
        .unwrap();
        let prepared = grounder
            .prepare(ObservationInput {
                source_json: source,
                source_sha256: &digest,
                question: Some("Synthetic question?"),
                prompt_version: PROMPT_VERSION,
                parser_version: PARSER_VERSION,
            })
            .await
            .unwrap();
        assert_eq!(prepared.prompt, "synthetic prepared observation prompt\r\n");
        assert_eq!(prepared.source_sha256, digest);
        assert_eq!(prepared.prompt_version, PROMPT_VERSION);
        assert_eq!(prepared.parser_version, PARSER_VERSION);
        server.abort();
    }

    #[tokio::test]
    async fn http_preparation_rejects_failure_and_unexpected_response_fields() {
        for (status, body) in [
            (StatusCode::BAD_REQUEST, json!({"error": "shape_rejected"})),
            (
                StatusCode::OK,
                json!({"prompt":"synthetic", "source_sha256":"synthetic", "prompt_version":PROMPT_VERSION, "parser_version":PARSER_VERSION, "extra":true}),
            ),
            (StatusCode::OK, json!({"error":"unexpected response"})),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let app = Router::new().route(
                "/v1/observation-analyses/prepare",
                axum::routing::post(move || {
                    let body = body.clone();
                    async move { (status, Json(body)) }
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let grounder = HttpSavedObservationGrounder::new(
                &format!("http://{address}"),
                "synthetic-service-token",
            )
            .unwrap();
            assert!(
                grounder
                    .prepare(ObservationInput {
                        source_json: "{}",
                        source_sha256: &"0".repeat(64),
                        question: None,
                        prompt_version: PROMPT_VERSION,
                        parser_version: PARSER_VERSION
                    })
                    .await
                    .is_err()
            );
            server.abort();
        }
    }

    struct Model(AtomicUsize);
    #[async_trait::async_trait]
    impl ModelProviderBridge for Model {
        async fn complete(
            &self,
            _: &TenantScope,
            request: &ModelCompletionRequest,
        ) -> Result<ModelCompletion, HostOpError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            assert_eq!(request.prompt, "synthetic prepared observation prompt\n");
            assert!(request.tools.is_empty());
            assert!(request.model.is_none());
            Ok(ModelCompletion {
                model: "actual-synthetic-model".into(),
                text: "{\"complete\":true}".into(),
                finish_reason: "stop".into(),
                tool_calls: vec![],
                prompt_tokens: 12,
                completion_tokens: 4,
            })
        }
    }
    struct Grounder {
        unavailable: bool,
    }

    struct FailingModel(AtomicUsize);
    struct InvalidAuditGrounder;
    #[async_trait::async_trait]
    impl SavedObservationGrounder for InvalidAuditGrounder {
        async fn prepare(
            &self,
            input: ObservationInput<'_>,
        ) -> Result<PreparedObservationPrompt, AppError> {
            Grounder { unavailable: false }.prepare(input).await
        }

        async fn ground(
            &self,
            _: ObservationInput<'_>,
            candidate: &str,
            _: Value,
        ) -> Result<GroundingResult, AppError> {
            Ok(GroundingResult {
                candidate_json: Some(candidate.into()),
                outcome: ObservationAnalysisOutcome::Grounded {
                    raw_answer: "Synthetic saved answer".into(),
                    citations: vec![],
                    audit: json!({"refs":[]}),
                },
            })
        }
    }

    #[tokio::test]
    async fn invalid_interpretation_preserves_received_model_config_and_usage() {
        let mut f = fixture(false, true, false).await;
        f.service.grounder = Arc::new(InvalidAuditGrounder);
        let queued = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "invalid-audit".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        let result = f
            .service
            .repository
            .get(&f.scope, queued.request.revision_id)
            .await
            .unwrap()
            .unwrap()
            .result
            .unwrap();
        assert_eq!(
            result.outcome,
            ObservationAnalysisOutcome::Failed {
                code: "analysis_result_invalid".into()
            }
        );
        assert_eq!(
            result.actual_model.as_deref(),
            Some("actual-synthetic-model")
        );
        assert_eq!(result.config_revision, Some(0));
        assert_eq!(result.prompt_tokens, 12);
        assert_eq!(result.completion_tokens, 4);
        assert!(result.candidate_json.is_none());
    }

    #[async_trait::async_trait]
    impl ModelProviderBridge for FailingModel {
        async fn complete(
            &self,
            _: &TenantScope,
            _: &ModelCompletionRequest,
        ) -> Result<ModelCompletion, HostOpError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err(HostOpError::failed(
                geo_worker::HostOp::ModelComplete,
                "model provider returned HTTP status 503",
            ))
        }
    }

    #[test]
    fn model_failures_use_fixed_codes_without_serializing_error_context() {
        use geo_worker::HostOp;
        for (message, expected) in [
            (
                "model provider returned HTTP status 401",
                "model_http_unauthorized",
            ),
            (
                "model provider returned HTTP status 429",
                "model_http_rate_limited",
            ),
            (
                "model provider returned HTTP status 503",
                "model_http_server_error",
            ),
            ("HTTP request failed", "model_transport_failed"),
            ("response is missing usage", "model_response_invalid"),
            (
                "invalid JSON: synthetic-private-response",
                "model_response_invalid",
            ),
            (
                "provider response exceeds the size limit",
                "model_response_too_large",
            ),
            (
                "project model settings unavailable",
                "model_settings_unavailable",
            ),
            ("synthetic-private-response", "model_failed"),
            (
                "model provider returned HTTP status 503 private-suffix",
                "model_failed",
            ),
        ] {
            let error = HostOpError::failed(HostOp::ModelComplete, message);
            assert_eq!(model_failure_code(&error), expected);
            let result = failed(model_failure_code(&error));
            result.validate().unwrap();
            let serialized = serde_json::to_string(&result).unwrap();
            assert!(!serialized.contains("synthetic-private"));
            assert!(!serialized.contains("private-suffix"));
            assert!(result.actual_model.is_none());
            assert!(result.config_revision.is_none());
        }
        assert_eq!(
            model_failure_code(&HostOpError::deadline_exceeded(
                HostOp::ModelComplete,
                60_000
            )),
            "model_timeout"
        );
        assert_eq!(
            model_failure_code(&HostOpError::denied(HostOp::ModelComplete, "synthetic")),
            "model_access_denied"
        );
    }

    #[tokio::test]
    async fn model_failure_is_terminal_without_inventing_response_provenance_or_retrying() {
        let mut f = fixture(false, true, false).await;
        let model = Arc::new(FailingModel(AtomicUsize::new(0)));
        f.service.model = Arc::new(
            ProjectConfiguredModelBridge::new(
                ProjectAiSettingsService::development(),
                Some(model.clone()),
            )
            .unwrap(),
        );
        let queued = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "model-failure".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        let revision = f
            .service
            .repository
            .get(&f.scope, queued.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        let result = revision.result.unwrap();
        assert_eq!(
            result.outcome,
            ObservationAnalysisOutcome::Failed {
                code: "model_http_server_error".into()
            }
        );
        assert!(result.actual_model.is_none());
        assert!(result.config_revision.is_none());
        assert_eq!(model.0.load(Ordering::SeqCst), 1);
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
    }
    #[async_trait::async_trait]
    impl SavedObservationGrounder for Grounder {
        async fn prepare(
            &self,
            input: ObservationInput<'_>,
        ) -> Result<PreparedObservationPrompt, AppError> {
            let ObservationInput {
                source_json: source,
                source_sha256: digest,
                question,
                prompt_version,
                parser_version,
            } = input;
            assert_eq!(question, Some("Synthetic question?"));
            assert_eq!(sha256_hex(source.as_bytes()), digest);
            assert_eq!(
                (prompt_version, parser_version),
                (PROMPT_VERSION, PARSER_VERSION)
            );
            Ok(PreparedObservationPrompt {
                prompt: "synthetic prepared observation prompt\n".into(),
                source_sha256: digest.into(),
                prompt_version: prompt_version.into(),
                parser_version: parser_version.into(),
            })
        }

        async fn ground(
            &self,
            input: ObservationInput<'_>,
            candidate: &str,
            protocol: Value,
        ) -> Result<GroundingResult, AppError> {
            let ObservationInput {
                source_json: source,
                source_sha256: digest,
                question,
                prompt_version,
                parser_version,
            } = input;
            assert_eq!(question, Some("Synthetic question?"));
            assert_eq!(sha256_hex(source.as_bytes()), digest);
            assert_eq!(protocol["model"], "measured-model");
            assert!(matches!(
                (prompt_version, parser_version),
                ("geo.observation.extract.v8", "geo.observation.extract.v10")
            ));
            if self.unavailable {
                return Err(AppError::capability_missing("unavailable"));
            }
            Ok(GroundingResult {
                candidate_json: Some(candidate.into()),
                outcome: ObservationAnalysisOutcome::Grounded {
                    raw_answer: "Synthetic saved answer".into(),
                    citations: vec![],
                    audit: json!({"kind":"observation_extraction","method":"llm_grounded","prompt_version":prompt_version,
                    "protocol":protocol,"refs":[{"path":"/messages/0/content","quote":"Synthetic saved answer"}],"source_sha256":digest}),
                },
            })
        }
    }
    struct Fixture {
        state: AppState,
        scope: TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        service: ObservationAnalysisService,
        model: Arc<Model>,
        original: ChannelTargetView,
    }
    async fn fixture(fixture_receipt: bool, identity_bound: bool, unavailable: bool) -> Fixture {
        fixture_with_detail(
            fixture_receipt,
            identity_bound,
            unavailable,
            "execution_deadline",
        )
        .await
    }

    async fn fixture_with_detail(
        fixture_receipt: bool,
        identity_bound: bool,
        unavailable: bool,
        detail: &str,
    ) -> Fixture {
        fixture_with_terminal(fixture_receipt, identity_bound, unavailable, detail, true).await
    }

    async fn fixture_with_terminal(
        fixture_receipt: bool,
        identity_bound: bool,
        unavailable: bool,
        detail: &str,
        terminal: bool,
    ) -> Fixture {
        fixture_with_source(
            fixture_receipt,
            identity_bound,
            unavailable,
            detail,
            terminal,
            false,
        )
        .await
    }

    async fn fixture_with_source(
        fixture_receipt: bool,
        identity_bound: bool,
        unavailable: bool,
        detail: &str,
        terminal: bool,
        evidence_only: bool,
    ) -> Fixture {
        let state = AppState::development_with_password("analysis-test");
        let tenant = TenantScope::new(DEVELOPMENT_OPERATOR_ID, DEVELOPMENT_TENANT_ID, None);
        let project = state
            .project_repository()
            .create(
                &tenant,
                ProjectCreate {
                    slug: None,
                    display_name: "Synthetic workspace".into(),
                    settings: ProjectSettings::default(),
                },
            )
            .await
            .unwrap();
        let scope = TenantScope::new(tenant.operator_id, tenant.tenant_id, Some(project.id));
        let jobs = state.channel_job_repository();
        let captures = Arc::new(MemoryObservationCaptureRepository::new(jobs.clone()));
        let gate = geo_domain::MemoryObservationAdmissionGate::default();
        let repository = Arc::new(
            MemoryObservationAnalysisRepository::new(jobs.clone(), captures.clone())
                .with_admission_gate(gate.clone()),
        );
        let extraction = Arc::new(
            MemoryObservationExtractionRepository::new(captures.clone())
                .with_automatic_admission(gate, repository.clone()),
        );
        let (target_id, attempt_id, account_id) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let now = Utc::now() - chrono::Duration::seconds(5);
        jobs.create_measurement_plan(
            &scope,
            "synthetic-plan",
            "synthetic-plan-digest",
            StandaloneMeasurementPlan {
                plan_id: Uuid::new_v4(),
                project_id: project.id,
                title: "Synthetic".into(),
                input_hash: "synthetic-plan-digest".into(),
                revision: 1,
                created_at: now,
                targets: vec![ChannelTarget {
                    target_id,
                    input: ChannelTargetInput::Measure {
                        account_id,
                        provider: "synthetic".into(),
                        model: "measured-model".into(),
                        surface: "consumer_web".into(),
                        search_mode: "web_search".into(),
                        protocol_version: "v1".into(),
                        question_set_version: "adhoc".into(),
                        question: "Synthetic question?".into(),
                        market: "global".into(),
                        language: "en".into(),
                        scheduled_at: now,
                        sample_ordinal: 0,
                        question_binding: None,
                    },
                }],
            },
        )
        .await
        .unwrap();
        jobs.claim(&scope, target_id, attempt_id, now)
            .await
            .unwrap();
        let source = r#"{"messages":[{"content":"Synthetic saved answer"}]}"#;
        if !evidence_only {
            captures
                .save(
                    &scope,
                    ObservationCaptureInput {
                        capture_id: Uuid::new_v4(),
                        target_id,
                        attempt_id,
                        account_id,
                        runner_session_id: Uuid::new_v4(),
                        original_identity: identity_bound.then(|| ObservationProviderIdentity {
                            provider: "synthetic".into(),
                            platform_account_id: "synthetic-account".into(),
                        }),
                        ordinal: 0,
                        observed_at: now + chrono::Duration::seconds(1),
                        snapshot: ObservationCaptureSnapshot::Source {
                            source_json: source.into(),
                            source_sha256: sha256_hex(source.as_bytes()),
                        },
                        owned_conversation: None,
                        completion: None,
                    },
                )
                .await
                .unwrap();
        }
        let original = if terminal {
            jobs.finish(
                &scope,
                target_id,
                attempt_id,
                ChannelOutcome {
                    status: ChannelOutcomeStatus::Unknown,
                    detail: Some(detail.into()),
                    occurred_at: now,
                    raw_answer: None,
                    citations: vec![],
                    public_url: None,
                    screenshot_ref: None,
                    connector_version: evidence_only.then(|| "synthetic-live".into()),
                    fixture: fixture_receipt,
                    runner_evidence: if evidence_only {
                        vec![json!({
                            "kind":"observation_capture",
                            "schema_version":"geo.observation.capture.v1",
                            "phase":"source",
                            "source_json":source,
                            "source_sha256":sha256_hex(source.as_bytes()),
                            "observed_at":now + chrono::Duration::seconds(1),
                        })]
                    } else {
                        vec![json!({
                            "kind":"runner_receipt",
                            "schema_version":"geo.runner.receipt.v1",
                            "provenance":"unknown",
                            "execution_id":Uuid::new_v4(),
                            "connector_version":"synthetic.v1",
                            "occurred_at":null,
                        })]
                    },
                },
                now + chrono::Duration::seconds(2),
            )
            .await
            .unwrap()
        } else {
            jobs.get_target(&scope, target_id).await.unwrap()
        };
        let model = Arc::new(Model(AtomicUsize::new(0)));
        let bridge = ProjectConfiguredModelBridge::new(
            ProjectAiSettingsService::development(),
            Some(model.clone()),
        )
        .unwrap();
        let service = ObservationAnalysisService::new(
            repository,
            jobs,
            captures,
            bridge,
            Arc::new(Grounder { unavailable }),
        )
        .with_extraction_repository(extraction);
        let state = state.with_observation_analysis(service.clone());
        Fixture {
            state,
            scope,
            target_id,
            attempt_id,
            service,
            model,
            original,
        }
    }

    struct SourceOnlyCaptures(Arc<dyn ObservationCaptureRepository>);

    #[async_trait::async_trait]
    impl ObservationCaptureRepository for SourceOnlyCaptures {
        async fn scan_sources(
            &self,
            at: DateTime<Utc>,
            after: Option<Uuid>,
            limit: usize,
        ) -> Result<Vec<geo_domain::ObservationCaptureSourceItem>, AppError> {
            self.0.scan_sources(at, after, limit).await
        }
        async fn get_source(
            &self,
            scope: &TenantScope,
            id: Uuid,
        ) -> Result<Option<geo_domain::ObservationCaptureSource>, AppError> {
            self.0.get_source(scope, id).await
        }
        async fn list_sources_for_attempt(
            &self,
            scope: &TenantScope,
            target: Uuid,
            attempt: Uuid,
        ) -> Result<Vec<geo_domain::ObservationCaptureSource>, AppError> {
            self.0
                .list_sources_for_attempt(scope, target, attempt)
                .await
        }
        async fn save(
            &self,
            _: &TenantScope,
            _: ObservationCaptureInput,
        ) -> Result<geo_domain::ObservationCaptureReceipt, AppError> {
            panic!("semantic consumer must not write lifecycle evidence")
        }
        async fn get(
            &self,
            _: &TenantScope,
            _: Uuid,
        ) -> Result<Option<geo_domain::ObservationCapture>, AppError> {
            panic!("semantic consumer must not decode lifecycle evidence")
        }
    }

    #[tokio::test]
    async fn semantic_results_and_reports_read_sources_without_lifecycle_access() {
        let mut f = fixture(true, true, false).await;
        f.service.captures = Arc::new(SourceOnlyCaptures(f.service.captures.clone()));
        let queued = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "source-only-analysis".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        let resolver = crate::ObservationEvidenceResolver::new(
            f.service.repository.clone(),
            f.service.captures.clone(),
        );
        assert_eq!(
            resolver
                .resolve(&f.scope, std::slice::from_ref(&f.original), Utc::now())
                .await
                .unwrap()
                .len(),
            1
        );
        let state = f
            .state
            .with_observation_analysis(f.service)
            .with_observation_evidence_resolver(resolver);
        let app = crate::router(state);
        let auth = analysis_test_auth(&app).await;
        let project = f.scope.project_id.unwrap();
        for path in [
            format!(
                "/api/v1/projects/{project}/channel-targets/{}/attempts/{}/analyses",
                f.target_id, f.attempt_id
            ),
            format!("/api/v1/projects/{project}/citation-insights"),
            format!("/api/v1/projects/{project}/measurement-report-preview"),
        ] {
            let response = app
                .clone()
                .oneshot(http("GET", &path, Some(&auth), json!({})))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{path}");
        }
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn source_recovery_admits_persisted_capture_once_without_replaying_history() {
        let f = fixture(false, true, false).await;
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let worker = crate::observation_extraction::ObservationExtractionService::new(
            repository.clone(),
            f.service.captures.clone(),
            f.service.model.clone(),
            f.service.grounder.clone(),
        )
        .with_continuation(Arc::new(f.service.clone()));
        let mut scan = crate::observation_extraction::SourceAdmissionScan::new();
        scan.tick(&worker, &f.service).await.unwrap();
        scan.tick(&worker, &f.service).await.unwrap();
        let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
        assert_eq!(ready.len(), 1);
        worker.dispatch(&f.scope, ready[0].intent_id).await.unwrap();
        scan.tick(&worker, &f.service).await.unwrap();
        assert!(
            repository
                .scan_ready(Utc::now(), None, 100)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        let intent = repository
            .get(&f.scope, ready[0].intent_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(intent.state, ObservationExtractionState::Completed);
        assert_eq!(intent.request.prompt_version, PROMPT_VERSION);
        assert_eq!(intent.request.parser_version, PARSER_VERSION);
    }

    #[tokio::test]
    async fn source_recovery_preserves_saved_analysis_and_allows_explicit_reanalysis() {
        let f = fixture(false, true, false).await;
        // A saved interpretation is sufficient even when no extraction intent
        // exists. Recovery must not infer the same saved source again.
        let saved = f
            .service
            .project_extraction_response(&f.scope, &received_intent(&f).await)
            .await
            .unwrap()
            .unwrap();
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let worker = crate::observation_extraction::ObservationExtractionService::new(
            repository.clone(),
            f.service.captures.clone(),
            f.service.model.clone(),
            f.service.grounder.clone(),
        )
        .with_continuation(Arc::new(f.service.clone()));
        let mut scan = crate::observation_extraction::SourceAdmissionScan::new();
        scan.tick(&worker, &f.service).await.unwrap();
        scan.tick(&worker, &f.service).await.unwrap();
        assert!(
            repository
                .scan_ready(Utc::now(), None, 100)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
        assert_eq!(
            f.service
                .repository
                .get(&f.scope, saved.request.revision_id)
                .await
                .unwrap(),
            Some(saved.clone())
        );

        let manual = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "explicit-saved-reanalysis".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        assert_ne!(manual.request.revision_id, saved.request.revision_id);
        f.service
            .execute(&f.scope, manual.request.revision_id)
            .await
            .unwrap();
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
    }

    async fn save_additional_source(f: &Fixture, source: &str, observed_at: DateTime<Utc>) -> Uuid {
        let capture_id = Uuid::new_v4();
        f.service
            .captures
            .save(
                &f.scope,
                ObservationCaptureInput {
                    capture_id,
                    target_id: f.target_id,
                    attempt_id: f.attempt_id,
                    account_id: f.original.target.input.account_id(),
                    runner_session_id: Uuid::new_v4(),
                    original_identity: Some(ObservationProviderIdentity {
                        provider: "synthetic".into(),
                        platform_account_id: "synthetic-account".into(),
                    }),
                    ordinal: 0,
                    observed_at,
                    snapshot: ObservationCaptureSnapshot::Source {
                        source_json: source.into(),
                        source_sha256: sha256_hex(source.as_bytes()),
                    },
                    owned_conversation: None,
                    completion: None,
                },
            )
            .await
            .unwrap();
        capture_id
    }

    #[tokio::test]
    async fn source_recovery_matches_saved_analysis_to_source_bytes_and_time() {
        // The same attempt can retain another source in its original receipt.
        // An interpretation of those bytes does not handle a different capture.
        for (same_source, same_time) in [(true, true), (false, true), (true, false)] {
            let f = fixture_with_source(false, true, false, "execution_deadline", true, true).await;
            let source = f
                .service
                .sources(&f.scope, &f.original, f.attempt_id)
                .await
                .unwrap()
                .remove(0);
            f.service
                .repository
                .project_response(
                    &f.scope,
                    "saved-evidence-analysis",
                    &"a".repeat(64),
                    ObservationAnalysisService::request(f.target_id, f.attempt_id, source),
                    ObservationAnalysisResult {
                        config_revision: None,
                        actual_model: Some("synthetic-saved-model".into()),
                        candidate_json: None,
                        outcome: ObservationAnalysisOutcome::Unverified {
                            reason: "source_incomplete".into(),
                        },
                        prompt_tokens: 3,
                        completion_tokens: 1,
                    },
                    Utc::now(),
                )
                .await
                .unwrap();
            let source = if same_source {
                r#"{"messages":[{"content":"Synthetic saved answer"}]}"#
            } else {
                r#"{"messages":[{"content":"Another synthetic saved answer"}]}"#
            };
            let observed_at = f.original.attempts[0].claimed_at
                + chrono::Duration::milliseconds(if same_time { 1_000 } else { 1_500 });
            let capture_id = save_additional_source(&f, source, observed_at).await;
            let needs_extraction = !(same_source && same_time);
            let repository = f.service.extraction_repository.as_ref().unwrap().clone();
            let worker = crate::observation_extraction::ObservationExtractionService::new(
                repository.clone(),
                f.service.captures.clone(),
                f.service.model.clone(),
                f.service.grounder.clone(),
            )
            .with_continuation(Arc::new(f.service.clone()));
            let mut scan = crate::observation_extraction::SourceAdmissionScan::new();
            scan.tick(&worker, &f.service).await.unwrap();
            scan.tick(&worker, &f.service).await.unwrap();
            let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
            assert_eq!(ready.len(), usize::from(needs_extraction));
            if let Some(ready) = ready.first() {
                let intent = repository
                    .get(&f.scope, ready.intent_id)
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(intent.request.source_capture_id, Some(capture_id));
                worker.dispatch(&f.scope, ready.intent_id).await.unwrap();
            }
            assert_eq!(
                f.model.0.load(Ordering::SeqCst),
                usize::from(needs_extraction)
            );
        }
    }

    #[tokio::test]
    async fn source_recovery_does_not_bypass_unresolved_manual_evidence_analysis() {
        let f = fixture_with_source(false, true, false, "execution_deadline", true, true).await;
        let manual = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "unresolved-evidence-analysis".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        let capture_id = save_additional_source(
            &f,
            r#"{"messages":[{"content":"Another synthetic saved answer"}]}"#,
            f.original.attempts[0].claimed_at + chrono::Duration::seconds(1),
        )
        .await;
        let capture = f
            .service
            .captures
            .get_source(&f.scope, capture_id)
            .await
            .unwrap()
            .unwrap();
        assert!(
            !f.service
                .needs_source_extraction(&f.scope, &capture)
                .await
                .unwrap()
        );
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let worker = crate::observation_extraction::ObservationExtractionService::new(
            repository.clone(),
            f.service.captures.clone(),
            f.service.model.clone(),
            f.service.grounder.clone(),
        );
        let mut scan = crate::observation_extraction::SourceAdmissionScan::new();
        scan.tick(&worker, &f.service).await.unwrap();
        scan.tick(&worker, &f.service).await.unwrap();
        let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
        assert_eq!(ready.len(), 1);
        let intent = repository
            .get(&f.scope, ready[0].intent_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            intent.request.manual_revision_id,
            Some(manual.request.revision_id)
        );
        assert_eq!(intent.request.source_capture_id, None);
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    async fn received_intent(f: &Fixture) -> ObservationExtractionIntent {
        let capture = f
            .service
            .captures
            .list_sources_for_attempt(&f.scope, f.target_id, f.attempt_id)
            .await
            .unwrap()
            .pop()
            .unwrap();
        let request = ObservationExtractionRequest {
            target_id: f.target_id,
            attempt_id: f.attempt_id,
            source_capture_id: Some(capture.capture_id),
            source_evidence_index: None,
            manual_revision_id: None,
            source_sha256: capture.source_sha256.clone(),
            prompt_version: PROMPT_VERSION.into(),
            parser_version: PARSER_VERSION.into(),
            policy_version: EXTRACTION_POLICY_VERSION.into(),
        };
        let now = Utc::now() - chrono::Duration::seconds(1);
        let mut intent = ObservationExtractionIntent::queued(
            request.clone(),
            request.intent_key(&f.scope).unwrap(),
            now,
        );
        intent.state = ObservationExtractionState::Running;
        intent.started_at = Some(now);
        intent
            .record_response(
                ObservationExtractionResponse {
                    model_text: "{\"complete\":true}".into(),
                    disposition: ObservationExtractionResponseDisposition::Complete,
                    actual_model: "durable-synthetic-model".into(),
                    config_revision: Some(3),
                    prompt_tokens: 21,
                    completion_tokens: 7,
                },
                now,
            )
            .unwrap();
        intent
    }

    #[tokio::test]
    async fn durable_projection_is_atomic_idempotent_and_never_calls_model() {
        let f = fixture(true, true, false).await;
        let intent = received_intent(&f).await;
        let (a, b) = tokio::join!(
            f.service.project_extraction_response(&f.scope, &intent),
            f.service.project_extraction_response(&f.scope, &intent)
        );
        let first = a.unwrap().unwrap();
        assert_eq!(first, b.unwrap().unwrap());
        assert_eq!(
            first,
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .unwrap()
                .unwrap()
        );
        let result = first.result.as_ref().unwrap();
        assert!(matches!(
            result.outcome,
            ObservationAnalysisOutcome::Grounded { .. }
        ));
        assert_eq!(
            result.actual_model.as_deref(),
            Some("durable-synthetic-model")
        );
        assert_eq!(
            (
                result.config_revision,
                result.prompt_tokens,
                result.completion_tokens
            ),
            (Some(3), 21, 7)
        );
        assert_eq!(
            f.service
                .repository
                .list_for_attempt(&f.scope, f.target_id, f.attempt_id, None, 20)
                .await
                .unwrap()
                .len(),
            1
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        let mut changed = intent.clone();
        changed.response.as_mut().unwrap().completion_tokens += 1;
        assert!(
            f.service
                .project_extraction_response(&f.scope, &changed)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn durable_projection_rejects_unsupported_policy_before_write_or_completed_replay() {
        let f = fixture(true, true, false).await;
        let mut intent = received_intent(&f).await;
        intent.request.policy_version = "geo.observation.automatic.unsupported".into();
        intent.intent_key = intent.request.intent_key(&f.scope).unwrap();
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .is_err()
        );
        assert!(
            f.service
                .repository
                .list_for_attempt(&f.scope, f.target_id, f.attempt_id, None, 20)
                .await
                .unwrap()
                .is_empty()
        );

        // Reproduce a checkpoint projected by an older process: even a valid
        // immutable completed analysis cannot make its unsupported policy run.
        let capture = f
            .service
            .captures
            .get(&f.scope, intent.request.source_capture_id.unwrap())
            .await
            .unwrap()
            .unwrap();
        let request = ObservationAnalysisRequest {
            revision_id: intent.intent_id,
            target_id: intent.request.target_id,
            attempt_id: intent.request.attempt_id,
            source: ObservationAnalysisSource::Capture {
                capture_id: intent.request.source_capture_id.unwrap(),
            },
            source_sha256: intent.request.source_sha256.clone(),
            observed_at: capture.input.observed_at,
            prompt_version: intent.request.prompt_version.clone(),
            parser_version: intent.request.parser_version.clone(),
        };
        let response = intent.response.as_ref().unwrap();
        let digest = sha256_hex(
            &serde_json::to_vec(&(
                "observation-extraction-projection.v1",
                &f.scope,
                &intent.request,
                &intent.intent_key,
                response,
                intent.response_received_at.unwrap(),
            ))
            .unwrap(),
        );
        let result = ObservationAnalysisResult {
            config_revision: response.config_revision,
            actual_model: Some(response.actual_model.clone()),
            candidate_json: None,
            outcome: ObservationAnalysisOutcome::Unverified {
                reason: "model_output_invalid".into(),
            },
            prompt_tokens: response.prompt_tokens,
            completion_tokens: response.completion_tokens,
        };
        let prior = f
            .service
            .repository
            .project_response(
                &f.scope,
                &format!("{AUTOMATIC_KEY_PREFIX}{}", intent.intent_key),
                &digest,
                request,
                result.clone(),
                Utc::now(),
            )
            .await
            .unwrap();
        intent.state = ObservationExtractionState::Completed;
        intent.completion = Some(result);
        intent.finished_at = prior.analyzed_at;
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .is_err()
        );
        assert_eq!(
            f.service
                .repository
                .get(&f.scope, intent.intent_id)
                .await
                .unwrap(),
            Some(prior)
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn durable_projection_defers_until_terminal_receipt_then_uses_same_response() {
        let f = fixture_with_terminal(true, true, false, "execution_deadline", false).await;
        let intent = received_intent(&f).await;
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            f.service
                .repository
                .list_for_attempt(&f.scope, f.target_id, f.attempt_id, None, 20)
                .await
                .unwrap()
                .is_empty()
        );
        let terminal = fixture(true, true, false).await.original.attempts[0]
            .outcome
            .clone()
            .unwrap();
        f.service
            .jobs
            .finish(&f.scope, f.target_id, f.attempt_id, terminal, Utc::now())
            .await
            .unwrap();
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn durable_projection_retries_grounding_without_creating_partial_revision() {
        let mut f = fixture(true, true, true).await;
        let intent = received_intent(&f).await;
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .is_err()
        );
        assert!(
            f.service
                .repository
                .list_for_attempt(&f.scope, f.target_id, f.attempt_id, None, 20)
                .await
                .unwrap()
                .is_empty()
        );
        f.service.grounder = Arc::new(Grounder { unavailable: false });
        assert!(
            f.service
                .project_extraction_response(&f.scope, &intent)
                .await
                .unwrap()
                .is_some()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn durable_projection_rejects_wrong_scope_source_versions_and_response_metadata() {
        let f = fixture(true, true, false).await;
        let intent = received_intent(&f).await;
        let wrong_scope = TenantScope::new(
            f.scope.operator_id,
            f.scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        assert!(
            f.service
                .project_extraction_response(&wrong_scope, &intent)
                .await
                .is_err()
        );
        for field in ["digest", "capture", "version", "model", "config"] {
            let mut invalid = intent.clone();
            match field {
                "digest" => invalid.request.source_sha256 = "0".repeat(64),
                "capture" => invalid.request.source_capture_id = Some(Uuid::new_v4()),
                "version" => invalid.request.parser_version = "geo.observation.extract.v6".into(),
                "model" => invalid.response.as_mut().unwrap().actual_model.clear(),
                "config" => invalid.response.as_mut().unwrap().config_revision = Some(-1),
                _ => unreachable!(),
            }
            invalid.intent_key = invalid.request.intent_key(&f.scope).unwrap();
            assert!(
                f.service
                    .project_extraction_response(&f.scope, &invalid)
                    .await
                    .is_err(),
                "{field}"
            );
        }
        let unbound = fixture(true, false, false).await;
        assert!(
            unbound
                .service
                .project_extraction_response(&unbound.scope, &received_intent(&unbound).await)
                .await
                .is_err()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn durable_projection_preserves_received_provenance_for_unverified_outputs() {
        for (disposition, reason) in [
            (
                ObservationExtractionResponseDisposition::Incomplete,
                "model_output_incomplete",
            ),
            (
                ObservationExtractionResponseDisposition::ToolCalls,
                "model_output_tool_calls",
            ),
            (
                ObservationExtractionResponseDisposition::UnexpectedFinish,
                "model_output_invalid",
            ),
        ] {
            let f = fixture(true, true, false).await;
            let mut intent = received_intent(&f).await;
            intent.response.as_mut().unwrap().disposition = disposition;
            let revision = f
                .service
                .project_extraction_response(&f.scope, &intent)
                .await
                .unwrap()
                .unwrap();
            let result = revision.result.unwrap();
            assert_eq!(
                result.outcome,
                ObservationAnalysisOutcome::Unverified {
                    reason: reason.into()
                }
            );
            assert_eq!(
                result.actual_model.as_deref(),
                Some("durable-synthetic-model")
            );
            assert_eq!(
                (
                    result.config_revision,
                    result.prompt_tokens,
                    result.completion_tokens
                ),
                (Some(3), 21, 7)
            );
            assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
        }
        let mut f = fixture(true, true, false).await;
        f.service.grounder = Arc::new(InvalidAuditGrounder);
        let intent = received_intent(&f).await;
        let result = f
            .service
            .project_extraction_response(&f.scope, &intent)
            .await
            .unwrap()
            .unwrap()
            .result
            .unwrap();
        assert_eq!(
            result.outcome,
            ObservationAnalysisOutcome::Unverified {
                reason: "analysis_result_invalid".into()
            }
        );
        assert_eq!(
            result.actual_model.as_deref(),
            Some("durable-synthetic-model")
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn manual_submission_cannot_use_automatic_projection_namespace() {
        let f = fixture(true, true, false).await;
        assert!(
            f.service
                .submit(
                    &f.scope,
                    f.target_id,
                    f.attempt_id,
                    AnalyzeSavedSource {
                        idempotency_key: format!("{AUTOMATIC_KEY_PREFIX}synthetic"),
                        capture_id: None,
                    }
                )
                .await
                .is_err()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn policy_timeout_capture_is_discoverable_and_reparsed_without_upgrading_unknown() {
        let f =
            fixture_with_detail(true, true, false, "official_search_observation_unverified").await;
        let sources = f
            .service
            .sources(&f.scope, &f.original, f.attempt_id)
            .await
            .unwrap();
        assert_eq!(sources.len(), 1);
        assert!(matches!(
            sources[0].source,
            ObservationAnalysisSource::Capture { .. }
        ));
        let queued = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "policy-source".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        let revision = f
            .service
            .repository
            .get(&f.scope, queued.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(
            revision.result.unwrap().outcome,
            ObservationAnalysisOutcome::Grounded { .. }
        ));
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        let receipt = f.original.attempts[0].outcome.as_ref().unwrap();
        assert_eq!(receipt.status, ChannelOutcomeStatus::Unknown);
        assert!(receipt.fixture);
        assert_eq!(
            receipt.detail.as_deref(),
            Some("official_search_observation_unverified")
        );
        let other = TenantScope::new(
            f.scope.operator_id,
            f.scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        assert!(
            f.service
                .sources(&other, &f.original, f.attempt_id)
                .await
                .unwrap()
                .is_empty()
        );
        let missing_identity =
            fixture_with_detail(true, false, false, "official_search_observation_unverified").await;
        assert!(
            missing_identity
                .service
                .sources(
                    &missing_identity.scope,
                    &missing_identity.original,
                    missing_identity.attempt_id
                )
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn saved_capture_survives_lost_response_and_analysis_never_changes_measurement() {
        let f = fixture(true, true, false).await;
        let input = || AnalyzeSavedSource {
            idempotency_key: "analysis-once".into(),
            capture_id: None,
        };
        let queued = f
            .service
            .submit(&f.scope, f.target_id, f.attempt_id, input())
            .await
            .unwrap();
        let replay = f
            .service
            .submit(&f.scope, f.target_id, f.attempt_id, input())
            .await
            .unwrap();
        assert_eq!(queued, replay);
        let id = queued.request.revision_id;
        let (a, b) = tokio::join!(
            f.service.execute(&f.scope, id),
            f.service.execute(&f.scope, id)
        );
        a.unwrap();
        b.unwrap();
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        let finished = f
            .service
            .repository
            .get(&f.scope, id)
            .await
            .unwrap()
            .unwrap();
        let result = finished.result.unwrap();
        assert_eq!(
            result.actual_model.as_deref(),
            Some("actual-synthetic-model")
        );
        assert_eq!(result.config_revision, Some(0));
        assert!(matches!(
            result.outcome,
            ObservationAnalysisOutcome::Grounded { .. }
        ));
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        let wrong_scope = TenantScope::new(
            f.scope.operator_id,
            f.scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        assert!(
            f.service
                .submit(&wrong_scope, f.target_id, f.attempt_id, input())
                .await
                .is_err()
        );
        let f = fixture(true, false, false).await;
        assert!(
            f.service
                .submit(&f.scope, f.target_id, f.attempt_id, input())
                .await
                .is_err()
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn grounding_failure_retries_only_saved_response_and_preserves_provenance() {
        let mut f = fixture(false, true, true).await;
        let queued = f
            .service
            .submit(
                &f.scope,
                f.target_id,
                f.attempt_id,
                AnalyzeSavedSource {
                    idempotency_key: "failure".into(),
                    capture_id: None,
                },
            )
            .await
            .unwrap();
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap_err();
        let waiting = f
            .service
            .repository
            .get(&f.scope, queued.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        assert!(waiting.result.is_none());
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        f.service.grounder = Arc::new(Grounder { unavailable: false });
        f.service
            .execute(&f.scope, queued.request.revision_id)
            .await
            .unwrap();
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        let finished = f
            .service
            .repository
            .get(&f.scope, queued.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            finished.result.unwrap().actual_model.as_deref(),
            Some("actual-synthetic-model")
        );
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
    }

    fn http(
        method: &str,
        path: &str,
        auth: Option<&(String, String)>,
        body: Value,
    ) -> Request<Body> {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("{path}?tenant_id={DEVELOPMENT_TENANT_ID}"))
            .header("host", "localhost:8080")
            .header("origin", "http://localhost:5173")
            .header("content-type", "application/json");
        if let Some((cookie, csrf)) = auth {
            request = request
                .header("cookie", cookie)
                .header(crate::CSRF_HEADER, csrf);
        }
        request.body(Body::from(body.to_string())).unwrap()
    }
    async fn json_body(response: axum::response::Response) -> Value {
        serde_json::from_slice(&to_bytes(response.into_body(), 1_000_000).await.unwrap()).unwrap()
    }

    async fn analysis_test_auth(app: &Router) -> (String, String) {
        let login = app
            .clone()
            .oneshot(http(
                "POST",
                "/api/v1/auth/login",
                None,
                json!({"login_name":"demo@localhost","password":"analysis-test"}),
            ))
            .await
            .unwrap();
        assert_eq!(login.status(), StatusCode::OK);
        let cookie = login.headers()[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        (
            cookie,
            json_body(login).await["csrf_token"]
                .as_str()
                .unwrap()
                .to_owned(),
        )
    }

    struct SlowModel {
        calls: AtomicUsize,
        started: tokio::sync::Notify,
    }

    #[tokio::test(start_paused = true)]
    async fn manual_admission_wakes_existing_dispatcher_after_persistence() {
        let mut f = fixture(false, true, false).await;
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let dispatcher = crate::ObservationExtractionService::new(
            repository.clone(),
            f.service.captures.clone(),
            f.service.model.clone(),
            f.service.grounder.clone(),
        );
        let wake = dispatcher.wake_handle();
        f.service = f.service.with_extraction_dispatcher(&dispatcher);
        let input = || AnalyzeSavedSource {
            idempotency_key: "wake-durable-manual".into(),
            capture_id: None,
        };
        let queued = f
            .service
            .submit(&f.scope, f.target_id, f.attempt_id, input())
            .await
            .unwrap();
        // No worker has started; this permit comes from admission, not a scan.
        tokio::time::timeout(Duration::from_millis(1), wake.notified())
            .await
            .unwrap();
        let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
        assert_eq!(ready.len(), 1);
        let intent = repository
            .get(&f.scope, ready[0].intent_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            intent.request.manual_revision_id,
            Some(queued.request.revision_id)
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
        let replay = f
            .service
            .submit(&f.scope, f.target_id, f.attempt_id, input())
            .await
            .unwrap();
        assert_eq!(replay, queued);
        tokio::time::timeout(Duration::from_millis(1), wake.notified())
            .await
            .unwrap();
        assert_eq!(
            repository
                .scan_ready(Utc::now(), None, 100)
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(
            f.service
                .submit(
                    &f.scope,
                    f.target_id,
                    f.attempt_id,
                    AnalyzeSavedSource {
                        idempotency_key: format!("{AUTOMATIC_KEY_PREFIX}reserved"),
                        capture_id: None,
                    }
                )
                .await
                .is_err()
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(1), wake.notified())
                .await
                .is_err()
        );
    }

    #[async_trait::async_trait]
    impl ModelProviderBridge for SlowModel {
        async fn complete(
            &self,
            scope: &TenantScope,
            request: &ModelCompletionRequest,
        ) -> Result<ModelCompletion, HostOpError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.started.notify_one();
            tokio::time::sleep(Duration::from_secs(220)).await;
            Model(AtomicUsize::new(0)).complete(scope, request).await
        }
    }

    #[tokio::test]
    async fn manual_attempt_evidence_uses_linked_source_without_fabricated_capture() {
        let f = fixture_with_source(
            false,
            false,
            false,
            "interpretation unavailable",
            true,
            true,
        )
        .await;
        let app = crate::router(f.state);
        let auth = analysis_test_auth(&app).await;
        let path = format!(
            "/api/v1/projects/{}/channel-targets/{}/attempts/{}/analyses",
            f.scope.project_id.unwrap(),
            f.target_id,
            f.attempt_id
        );
        let posted = app
            .oneshot(http(
                "POST",
                &path,
                Some(&auth),
                json!({"idempotency_key":"evidence-generation"}),
            ))
            .await
            .unwrap();
        assert_eq!(posted.status(), StatusCode::ACCEPTED);
        let revision: ObservationAnalysisRevision =
            serde_json::from_value(json_body(posted).await).unwrap();
        assert!(matches!(
            revision.request.source,
            ObservationAnalysisSource::AttemptEvidence { evidence_index: 0 }
        ));
        let repository = f.service.extraction_repository.as_ref().unwrap();
        let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
        let intent = repository
            .get(&f.scope, ready[0].intent_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(intent.request.source_capture_id, None);
        assert_eq!(intent.request.source_evidence_index, Some(0));
        assert_eq!(
            intent.request.manual_revision_id,
            Some(revision.request.revision_id)
        );
        f.service
            .execute(&f.scope, revision.request.revision_id)
            .await
            .unwrap();
        let finished = f
            .service
            .repository
            .get(&f.scope, revision.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(finished.state, ObservationAnalysisState::Completed);
        assert!(matches!(
            finished.result.unwrap().outcome,
            ObservationAnalysisOutcome::Grounded { .. }
        ));
        assert_eq!(f.model.0.load(Ordering::SeqCst), 1);
        assert!(
            f.service
                .captures
                .list_sources_for_attempt(&f.scope, f.target_id, f.attempt_id)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
    }

    #[tokio::test(start_paused = true)]
    async fn manual_post_disconnect_and_reads_beyond_old_deadlines_preserve_one_inference() {
        let mut f = fixture(false, true, false).await;
        let model = Arc::new(SlowModel {
            calls: AtomicUsize::new(0),
            started: tokio::sync::Notify::new(),
        });
        f.service.model = Arc::new(
            ProjectConfiguredModelBridge::new(
                ProjectAiSettingsService::development(),
                Some(model.clone()),
            )
            .unwrap(),
        );
        let app = crate::router(f.state.with_observation_analysis(f.service.clone()));
        let auth = analysis_test_auth(&app).await;
        let path = format!(
            "/api/v1/projects/{}/channel-targets/{}/attempts/{}/analyses",
            f.scope.project_id.unwrap(),
            f.target_id,
            f.attempt_id
        );
        let posted = app
            .clone()
            .oneshot(http(
                "POST",
                &path,
                Some(&auth),
                json!({"idempotency_key":"durable-manual"}),
            ))
            .await
            .unwrap();
        assert_eq!(posted.status(), StatusCode::ACCEPTED);
        let revision: ObservationAnalysisRevision =
            serde_json::from_value(json_body(posted).await).unwrap();
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let ready = repository.scan_ready(Utc::now(), None, 100).await.unwrap();
        assert_eq!(ready.len(), 1);
        let intent_id = ready[0].intent_id;
        let worker = crate::observation_extraction::ObservationExtractionService::new(
            repository.clone(),
            f.service.captures.clone(),
            f.service.model.clone(),
            f.service.grounder.clone(),
        )
        .with_continuation(Arc::new(f.service.clone()));
        let task = tokio::spawn({
            let worker = worker.clone();
            let scope = f.scope.clone();
            async move { worker.dispatch(&scope, intent_id).await }
        });
        model.started.notified().await;
        let waiter = tokio::spawn({
            let scope = f.scope.clone();
            async move {
                worker
                    .wait_response(&scope, intent_id, Duration::from_secs(300))
                    .await
            }
        });
        waiter.abort();
        tokio::time::advance(Duration::from_secs(181)).await;
        let page = json_body(
            app.clone()
                .oneshot(http("GET", &path, Some(&auth), json!({})))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(page["items"][0]["state"], "running");
        let replay = json_body(
            app.clone()
                .oneshot(http(
                    "POST",
                    &path,
                    Some(&auth),
                    json!({"idempotency_key":"durable-manual"}),
                ))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(
            replay["request"]["revision_id"],
            json!(revision.request.revision_id)
        );
        assert_eq!(model.calls.load(Ordering::SeqCst), 1);
        tokio::time::advance(Duration::from_secs(40)).await;
        task.await.unwrap().unwrap();
        let finished = f
            .service
            .repository
            .get(&f.scope, revision.request.revision_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(finished.state, ObservationAnalysisState::Completed);
        assert!(matches!(
            finished.result.unwrap().outcome,
            ObservationAnalysisOutcome::Grounded { .. }
        ));
        assert_eq!(model.calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        let next = json_body(
            app.oneshot(http(
                "POST",
                &path,
                Some(&auth),
                json!({"idempotency_key":"explicit-next-generation"}),
            ))
            .await
            .unwrap(),
        )
        .await;
        assert_ne!(
            next["request"]["revision_id"],
            json!(revision.request.revision_id)
        );
        assert_eq!(model.calls.load(Ordering::SeqCst), 1);
    }

    /// Finishes the persisted projection during GET's status read, so this test
    /// fails if GET reads revision history first and then stops polling.
    struct CompleteDuringStatusRead {
        repository: Arc<dyn ObservationExtractionRepository>,
        analysis: ObservationAnalysisService,
        intent_id: Uuid,
        token: Uuid,
    }
    #[async_trait::async_trait]
    impl ObservationExtractionRepository for CompleteDuringStatusRead {
        async fn interrupt_with_result(
            &self,
            scope: &TenantScope,
            id: Uuid,
            token: Uuid,
            reason: geo_domain::ObservationExtractionInterruption,
            result: ObservationAnalysisResult,
            resolved: bool,
            at: DateTime<Utc>,
        ) -> Result<ObservationExtractionIntent, AppError> {
            self.repository
                .interrupt_with_result(scope, id, token, reason, result, resolved, at)
                .await
        }
        async fn admit_manual(
            &self,
            scope: &TenantScope,
            key: &str,
            digest: &str,
            request: ObservationAnalysisRequest,
            at: DateTime<Utc>,
        ) -> Result<geo_domain::ManualExtractionAdmission, AppError> {
            self.repository
                .admit_manual(scope, key, digest, request, at)
                .await
        }
        async fn admit_automatic(
            &self,
            scope: &TenantScope,
            request: geo_domain::ObservationExtractionRequest,
            at: DateTime<Utc>,
        ) -> Result<geo_domain::AutomaticExtractionAdmission, AppError> {
            self.repository.admit_automatic(scope, request, at).await
        }
        async fn scan_unqueued_sources(
            &self,
            at: DateTime<Utc>,
            after: Option<Uuid>,
            limit: usize,
        ) -> Result<Vec<geo_domain::ObservationExtractionBackfillItem>, AppError> {
            self.repository
                .scan_unqueued_sources(at, after, limit)
                .await
        }
        async fn status_for_attempt(
            &self,
            scope: &TenantScope,
            target: Uuid,
            attempt: Uuid,
        ) -> Result<Option<ObservationExtractionStatus>, AppError> {
            let intent = self.repository.get(scope, self.intent_id).await?.unwrap();
            let revision = self
                .analysis
                .project_extraction_response(scope, &intent)
                .await?
                .unwrap();
            self.repository
                .complete(
                    scope,
                    intent.intent_id,
                    self.token,
                    revision.result.unwrap(),
                    Utc::now(),
                )
                .await?;
            self.repository
                .status_for_attempt(scope, target, attempt)
                .await
        }
        async fn get(
            &self,
            _: &TenantScope,
            _: Uuid,
        ) -> Result<Option<ObservationExtractionIntent>, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn scan_ready(
            &self,
            _: DateTime<Utc>,
            _: Option<Uuid>,
            _: usize,
        ) -> Result<Vec<geo_domain::ObservationExtractionReadyItem>, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn claim(
            &self,
            _: &TenantScope,
            _: Uuid,
            _: DateTime<Utc>,
        ) -> Result<Option<geo_domain::ObservationExtractionClaim>, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn claim_response(
            &self,
            _: &TenantScope,
            _: Uuid,
        ) -> Result<Option<geo_domain::ObservationExtractionClaim>, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn record_response(
            &self,
            _: &TenantScope,
            _: Uuid,
            _: Uuid,
            _: ObservationExtractionResponse,
            _: DateTime<Utc>,
        ) -> Result<ObservationExtractionIntent, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn complete(
            &self,
            _: &TenantScope,
            _: Uuid,
            _: Uuid,
            _: ObservationAnalysisResult,
            _: DateTime<Utc>,
        ) -> Result<ObservationExtractionIntent, AppError> {
            unreachable!("status-only test adapter")
        }
        async fn interrupt(
            &self,
            _: &TenantScope,
            _: Uuid,
            _: Uuid,
            _: geo_domain::ObservationExtractionInterruption,
            _: DateTime<Utc>,
        ) -> Result<ObservationExtractionIntent, AppError> {
            unreachable!("status-only test adapter")
        }
    }

    #[tokio::test]
    async fn http_completion_during_status_read_includes_projected_revision_in_same_page() {
        let f = fixture(false, true, false).await;
        let received = received_intent(&f).await;
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let geo_domain::AutomaticExtractionAdmission::Intent(queued) = repository
            .admit_automatic(&f.scope, received.request.clone(), received.created_at)
            .await
            .unwrap()
        else {
            panic!("source admitted")
        };
        let claim = repository
            .claim(&f.scope, queued.intent_id, received.created_at)
            .await
            .unwrap()
            .unwrap();
        repository
            .record_response(
                &f.scope,
                queued.intent_id,
                claim.claim_token,
                received.response.unwrap(),
                Utc::now(),
            )
            .await
            .unwrap();
        let completion = Arc::new(CompleteDuringStatusRead {
            repository,
            analysis: f.service.clone(),
            intent_id: queued.intent_id,
            token: claim.claim_token,
        });
        let app =
            crate::router(f.state.clone().with_observation_analysis(
                f.service.clone().with_extraction_repository(completion),
            ));
        let auth = analysis_test_auth(&app).await;
        let path = format!(
            "/api/v1/projects/{}/channel-targets/{}/attempts/{}/analyses",
            f.scope.project_id.unwrap(),
            f.target_id,
            f.attempt_id
        );
        let response = app
            .oneshot(http("GET", &path, Some(&auth), json!({})))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["extraction"]["state"], "completed");
        assert_eq!(body["items"].as_array().unwrap().len(), 1);
        assert_eq!(body["items"][0]["result"]["outcome"]["status"], "grounded");
        assert_eq!(
            body["items"][0]["result"]["outcome"]["raw_answer"],
            "Synthetic saved answer"
        );
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn http_extraction_status_is_scoped_minimal_and_preserves_original_receipt() {
        let f = fixture(false, true, false).await;
        let received = received_intent(&f).await;
        let repository = f.service.extraction_repository.as_ref().unwrap().clone();
        let geo_domain::AutomaticExtractionAdmission::Intent(queued) = repository
            .admit_automatic(&f.scope, received.request.clone(), received.created_at)
            .await
            .unwrap()
        else {
            panic!("source admitted")
        };
        let state = f.state.clone().with_observation_analysis(
            f.service
                .clone()
                .with_extraction_repository(repository.clone()),
        );
        let app = crate::router(state);
        let auth = analysis_test_auth(&app).await;
        let path = format!(
            "/api/v1/projects/{}/channel-targets/{}/attempts/{}/analyses",
            f.scope.project_id.unwrap(),
            f.target_id,
            f.attempt_id
        );
        let response = app
            .clone()
            .oneshot(http("GET", &path, Some(&auth), json!({})))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = json_body(response).await;
        assert_eq!(body["items"], json!([]));
        assert_eq!(body["extraction"]["state"], "queued");
        assert_eq!(body["extraction"].as_object().unwrap().len(), 5);

        for (project, target, attempt) in [
            (Uuid::new_v4().into(), f.target_id, f.attempt_id),
            (f.scope.project_id.unwrap(), Uuid::new_v4(), f.attempt_id),
            (f.scope.project_id.unwrap(), f.target_id, Uuid::new_v4()),
        ] {
            let wrong = format!(
                "/api/v1/projects/{project}/channel-targets/{target}/attempts/{attempt}/analyses"
            );
            let response = app
                .clone()
                .oneshot(http("GET", &wrong, Some(&auth), json!({})))
                .await
                .unwrap();
            assert_ne!(response.status(), StatusCode::OK);
            assert!(json_body(response).await.get("extraction").is_none());
        }
        let claim = repository
            .claim(&f.scope, queued.intent_id, received.created_at)
            .await
            .unwrap()
            .unwrap();
        repository
            .interrupt(
                &f.scope,
                queued.intent_id,
                claim.claim_token,
                geo_domain::ObservationExtractionInterruption::InferenceInterrupted,
                Utc::now(),
            )
            .await
            .unwrap();
        let response = app
            .oneshot(http("GET", &path, Some(&auth), json!({})))
            .await
            .unwrap();
        let body = json_body(response).await;
        assert_eq!(body["extraction"]["state"], "interrupted");
        assert_eq!(body["extraction"]["interruption"], "inference_interrupted");
        assert_eq!(body["items"], json!([]));
        assert_eq!(
            f.service
                .jobs
                .get_target(&f.scope, f.target_id)
                .await
                .unwrap(),
            f.original
        );
        assert_eq!(f.model.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn http_requires_auth_and_rejects_caller_source_or_model_overrides() {
        let f = fixture(false, true, false).await;
        let path = format!(
            "/api/v1/projects/{}/channel-targets/{}/attempts/{}/analyses",
            f.scope.project_id.unwrap(),
            f.target_id,
            f.attempt_id
        );
        let app = crate::router(f.state);
        assert_eq!(
            app.clone()
                .oneshot(http("GET", &path, None, json!({})))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let login = app
            .clone()
            .oneshot(http(
                "POST",
                "/api/v1/auth/login",
                None,
                json!({"login_name":"demo@localhost","password":"analysis-test"}),
            ))
            .await
            .unwrap();
        assert_eq!(login.status(), StatusCode::OK);
        let cookie = login.headers()[SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let auth = (
            cookie,
            json_body(login).await["csrf_token"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
        let response = app
            .clone()
            .oneshot(http("GET", &path, Some(&auth), json!({})))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            json_body(response).await["sources"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        for field in [
            "source_json",
            "source_sha256",
            "model",
            "observed_at",
            "scope",
        ] {
            let mut body = json!({"idempotency_key":"key"});
            body[field] = json!("caller override");
            assert_eq!(
                app.clone()
                    .oneshot(http("POST", &path, Some(&auth), body))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
        let response = app
            .oneshot(http(
                "POST",
                &path,
                Some(&auth),
                json!({"idempotency_key":"key"}),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        assert_eq!(json_body(response).await["state"], "queued");
    }
}

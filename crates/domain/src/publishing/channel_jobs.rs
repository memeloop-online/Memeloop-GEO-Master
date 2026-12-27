//! Frozen external channel targets and server-owned execution evidence.
//! Browser observations are not content-generation or customer-supplied receipts.

use std::{collections::HashMap, sync::Arc};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::{
    AppError, ChannelSecret, EvidenceRef, FrozenQuestionBinding, ProjectId, QuestionPurpose,
    QuestionReference, ReportEvidenceReference, ReportManifestKind, ReportManifestRef,
    ReportMeasurementStatus, ReportMeasurementTarget, ReportPublicationStatus,
    ReportPublicationTarget, RichPublicationPayload, RunId, TenantScope, sha256_hex,
};

/// Reversible preflight and publication retain their existing five-minute window.
pub const CHANNEL_EXECUTION_LEASE: chrono::Duration = chrono::Duration::minutes(5);
pub const CHANNEL_BROWSER_REQUEST_TIMEOUT_SECONDS: u64 = 60;
pub const CHANNEL_MEASUREMENT_RUNNER_TIMEOUT_SECONDS: u64 = 240;
pub const CHANNEL_MEASUREMENT_REQUEST_TIMEOUT_SECONDS: u64 =
    CHANNEL_MEASUREMENT_RUNNER_TIMEOUT_SECONDS + 10;
/// Identity recheck, execution, session renewal, close, and bookkeeping margin.
/// Starts at the irreversible claim, not at the beginning of browser preflight.
pub const CHANNEL_MEASUREMENT_LEASE: chrono::Duration = chrono::Duration::seconds(
    (3 * CHANNEL_BROWSER_REQUEST_TIMEOUT_SECONDS + CHANNEL_MEASUREMENT_REQUEST_TIMEOUT_SECONDS + 30)
        as i64,
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChannelTargetInput {
    Publish {
        source_id: Uuid,
        source_version_id: Uuid,
        platform: String,
        placement_slot: String,
        account_id: Uuid,
        title: String,
        body: String,
        body_sha256: String,
    },
    /// Database-owned immutable distribution input; never accepted by public plan DTOs.
    GeneratedPublish {
        content_revision_id: Uuid,
        variant_id: Uuid,
        publication_intent_id: Uuid,
        /// Historical coverage projection; nil when origin_request_id is set.
        distribution_target_id: Uuid,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin_request_id: Option<Uuid>,
        platform: String,
        placement_slot: String,
        account_id: Uuid,
        title: String,
        body: String,
        body_sha256: String,
        payload_hash: String,
        evidence: Vec<EvidenceRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rich_payload: Option<RichPublicationPayload>,
    },
    Measure {
        account_id: Uuid,
        provider: String,
        model: String,
        surface: String,
        search_mode: String,
        protocol_version: String,
        question_set_version: String,
        question: String,
        market: String,
        language: String,
        scheduled_at: DateTime<Utc>,
        sample_ordinal: u32,
        /// Absent on all historical ad-hoc samples. Never infer classification
        /// from the legacy free-text question-set version.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        question_binding: Option<FrozenQuestionBinding>,
    },
}

impl ChannelTargetInput {
    pub fn account_id(&self) -> Uuid {
        match self {
            Self::Publish { account_id, .. }
            | Self::GeneratedPublish { account_id, .. }
            | Self::Measure { account_id, .. } => *account_id,
        }
    }

    pub fn is_publication(&self) -> bool {
        matches!(self, Self::Publish { .. } | Self::GeneratedPublish { .. })
    }

    pub fn comparison_key(&self) -> Option<String> {
        match self {
            Self::Measure {
                provider,
                model,
                surface,
                search_mode,
                protocol_version,
                question_set_version,
                market,
                language,
                question_binding,
                ..
            } => {
                let legacy = format!(
                    "{provider}|{model}|{surface}|{search_mode}|{protocol_version}|{question_set_version}|{market}|{language}"
                );
                Some(match question_binding {
                    None => legacy,
                    Some(binding) => format!(
                        "{legacy}|{}|{}",
                        match binding.purpose {
                            QuestionPurpose::Optimization => "optimization",
                            QuestionPurpose::FrozenEvaluation => "frozen_evaluation",
                        },
                        binding.split_policy_version
                    ),
                })
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelTarget {
    pub target_id: Uuid,
    pub input: ChannelTargetInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelPlan {
    pub plan_id: Uuid,
    pub project_id: ProjectId,
    pub cycle_id: Uuid,
    pub input_hash: String,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    /// Complete and sealed, including unsupported or presently unauthenticated targets.
    pub targets: Vec<ChannelTarget>,
}

/// Project-owned measurement, independent of knowledge or optimization cycles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StandaloneMeasurementPlan {
    pub plan_id: Uuid,
    pub project_id: ProjectId,
    pub title: String,
    pub input_hash: String,
    pub revision: i32,
    pub created_at: DateTime<Utc>,
    pub targets: Vec<ChannelTarget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct MeasurementRunReceipt {
    pub run_id: RunId,
    pub plan_id: Uuid,
    pub target_id: Uuid,
}

impl StandaloneMeasurementPlan {
    pub fn validate(&self, scope: &TenantScope) -> Result<(), AppError> {
        if scope.project_id != Some(self.project_id) {
            return Err(AppError::forbidden("measurement plan outside project"));
        }
        if self.title.trim().is_empty()
            || self.revision <= 0
            || self.targets.is_empty()
            || self
                .targets
                .iter()
                .any(|target| !matches!(target.input, ChannelTargetInput::Measure { .. }))
        {
            return Err(AppError::invalid_request(
                "invalid standalone measurement plan",
            ));
        }
        let mut ids = std::collections::HashSet::new();
        if self
            .targets
            .iter()
            .any(|target| !ids.insert(target.target_id))
        {
            return Err(AppError::invalid_request("duplicate measurement target"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelOutcomeStatus {
    Published,
    Verified,
    Unknown,
    Failed,
    LoginRequired,
    Unsupported,
    Observed,
    Refused,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelOutcome {
    pub status: ChannelOutcomeStatus,
    pub detail: Option<String>,
    pub occurred_at: DateTime<Utc>,
    pub raw_answer: Option<String>,
    pub citations: Vec<String>,
    pub public_url: Option<String>,
    pub screenshot_ref: Option<String>,
    pub connector_version: Option<String>,
    /// Original structured runner readback/search evidence; never client-supplied.
    pub runner_evidence: Vec<serde_json::Value>,
    /// Explicit provenance. Fixture responses must never claim a real observation.
    pub fixture: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelAttempt {
    pub attempt_id: Uuid,
    pub target_id: Uuid,
    pub claimed_at: DateTime<Utc>,
    pub outcome: Option<ChannelOutcome>,
    pub received_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PublicationWithdrawalState {
    AwaitingPublication,
    Ready,
    Claimed,
    Unknown,
    Withdrawn,
}

/// Cleanup authority is frozen with the original publication claim. It never
/// changes the original receipt and never accepts a caller-selected asset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicationWithdrawal {
    pub scope: TenantScope,
    pub request_id: Uuid,
    pub target_id: Uuid,
    pub attempt_id: Uuid,
    pub account_id: Uuid,
    pub state: PublicationWithdrawalState,
    pub external_id: Option<String>,
    pub public_url: Option<String>,
    pub execution_id: Option<Uuid>,
    pub claimed_at: Option<DateTime<Utc>>,
    pub evidence: serde_json::Value,
    pub finished_at: Option<DateTime<Utc>>,
    pub error_code: Option<String>,
}

pub fn resolve_publication_withdrawal(
    row: &mut PublicationWithdrawal,
    target: &ChannelTarget,
    attempt: &ChannelAttempt,
) -> Result<(), AppError> {
    if row.state != PublicationWithdrawalState::AwaitingPublication {
        return Ok(());
    }
    let ChannelTargetInput::GeneratedPublish {
        origin_request_id: Some(request_id),
        platform,
        placement_slot,
        account_id,
        title,
        body,
        rich_payload: None,
        ..
    } = &target.input
    else {
        return Err(AppError::conflict("withdrawal publication binding differs"));
    };
    if target.target_id != row.target_id
        || attempt.attempt_id != row.attempt_id
        || attempt.target_id != row.target_id
        || *request_id != row.request_id
        || *account_id != row.account_id
        || placement_slot != "short_post"
        || platform != "zhihu"
    {
        return Err(AppError::conflict("withdrawal publication binding differs"));
    }
    let Some(outcome) = &attempt.outcome else {
        return Ok(());
    };
    let Some(received_at) = attempt.received_at else {
        return Ok(());
    };
    if outcome.fixture
        || outcome
            .connector_version
            .as_ref()
            .is_none_or(|v| v.is_empty() || v.len() > 100 || v.starts_with("fixture"))
    {
        return Ok(());
    }
    // A matching page or post-submit navigation can identify an old post.
    // Only the original operation's correlated creation response authorizes
    // destructive cleanup; navigation candidates remain read-only evidence.
    let candidates: Vec<_> = outcome
        .runner_evidence
        .iter()
        .filter(|p| p["kind"] == "publication_created")
        .collect();
    if candidates.len() != 1 {
        return Ok(());
    }
    let p = candidates[0];
    let Some(url) = p["url"].as_str() else {
        return Ok(());
    };
    let Some(id) = url.strip_prefix("https://www.zhihu.com/pin/") else {
        return Ok(());
    };
    let expected = crate::plain_text_publication_readback_hash(placement_slot, title, body);
    let observed = p["observed_at"]
        .as_str()
        .and_then(|v| v.parse::<DateTime<Utc>>().ok());
    if id.is_empty()
        || id.starts_with('0')
        || id.len() > 40
        || !id.bytes().all(|b| b.is_ascii_digit())
        || p["schema_version"] != "geo.publication.created.v1"
        || p["external_id"] != id
        || p["request_method"] != "POST"
        || p["request_url"] != "https://www.zhihu.com/api/v4/content/publish"
        || !p["http_status"]
            .as_u64()
            .is_some_and(|s| (200..300).contains(&s))
        || p["expected_sha256"] != expected
        || p["attempt_id"] != row.attempt_id.to_string()
        || p["target_id"] != row.target_id.to_string()
        || p["account_id"] != row.account_id.to_string()
        || p["connector_version"].as_str() != outcome.connector_version.as_deref()
        || !observed.is_some_and(|at| at >= attempt.claimed_at && at <= received_at)
    {
        return Ok(());
    }
    row.external_id = Some(id.into());
    row.public_url = Some(url.into());
    row.evidence = serde_json::json!({"expected_sha256":expected,"connector_version":outcome.connector_version});
    row.state = PublicationWithdrawalState::Ready;
    Ok(())
}

pub fn finish_publication_withdrawal(
    row: &mut PublicationWithdrawal,
    execution_id: Uuid,
    evidence: serde_json::Value,
    received_at: DateTime<Utc>,
) -> Result<(), AppError> {
    if row.state != PublicationWithdrawalState::Claimed
        || row.execution_id != Some(execution_id)
        || row.claimed_at.is_none_or(|at| at > received_at)
        || serde_json::to_vec(&evidence).map_or(true, |v| v.len() > 4096)
    {
        return Err(AppError::conflict(
            "withdrawal completion differs from claim",
        ));
    }
    let at = evidence["observed_at"]
        .as_str()
        .and_then(|s| s.parse::<DateTime<Utc>>().ok());
    let verified = evidence["schema_version"] == "geo.publication.withdrawal.v1"
        && evidence["execution_id"] == execution_id.to_string()
        && evidence["external_id"].as_str() == row.external_id.as_deref()
        && row.external_id.is_some()
        && row.public_url.is_some()
        && evidence["public_url"].as_str() == row.public_url.as_deref()
        && evidence["expected_sha256"] == row.evidence["expected_sha256"]
        && evidence["connector_version"] == row.evidence["connector_version"]
        && evidence["provenance"] == "live"
        && evidence["delete_confirmed"] == true
        && evidence["delete_status"]
            .as_u64()
            .is_some_and(|s| (200..300).contains(&s))
        && evidence["absence_status"]
            .as_u64()
            .is_some_and(|s| [404, 410].contains(&s))
        && at.is_some_and(|at| at >= row.claimed_at.expect("checked") && at <= received_at);
    row.state = if verified {
        PublicationWithdrawalState::Withdrawn
    } else {
        PublicationWithdrawalState::Unknown
    };
    row.error_code = (!verified).then(|| "withdrawal_unverified".into());
    if verified {
        row.evidence = evidence;
    }
    row.finished_at = Some(received_at);
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelTargetView {
    pub target: ChannelTarget,
    pub attempts: Vec<ChannelAttempt>,
}

/// A repository-discovered, tenant-scoped target that has never been attempted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChannelDispatchCandidate {
    pub scope: TenantScope,
    pub target_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelCycleInputs {
    pub manifests: Vec<ReportManifestRef>,
    pub publications: Option<Vec<ReportPublicationTarget>>,
    pub measurements: Option<Vec<ReportMeasurementTarget>>,
}

/// Deliberately not a report, answer, evidence payload, or optimizer action.
/// Only these identities can be passed to a future optimization consumer;
/// that consumer must fetch any further facts through its own scoped gate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OptimizationEligibleProjection {
    pub cycle_id: Uuid,
    pub observations: Vec<OptimizationEligibleObservation>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OptimizationEligibleObservation {
    pub target_id: Uuid,
    pub observation_id: Uuid,
    pub question: QuestionReference,
    pub protocol_comparison_key: String,
}

/// Never projects held-out text, answers, citations, free-text details,
/// report findings, or mixed-purpose counts, including nested evidence.
/// Evidence must be a timely live official search observation whose frozen
/// target fields match the runner's original proof.
pub fn optimization_eligible_projection(
    scope: &TenantScope,
    plan: &ChannelPlan,
    attempts: &HashMap<Uuid, Vec<ChannelAttempt>>,
    as_of: DateTime<Utc>,
) -> Result<OptimizationEligibleProjection, AppError> {
    if scope.project_id != Some(plan.project_id) {
        return Err(AppError::forbidden(
            "optimization projection outside project scope",
        ));
    }
    let mut observations = Vec::new();
    for target in &plan.targets {
        let ChannelTargetInput::Measure {
            account_id,
            provider,
            model,
            surface,
            search_mode,
            protocol_version,
            question_set_version,
            question,
            market,
            language,
            scheduled_at,
            sample_ordinal,
            question_binding: Some(binding),
        } = &target.input
        else {
            continue;
        };
        if binding.purpose != QuestionPurpose::Optimization
            || question_set_version != &binding.reference.question_set_version_id.to_string()
        {
            continue;
        }
        let Some(attempt) = attempts
            .get(&target.target_id)
            .and_then(|items| items.last())
        else {
            continue;
        };
        let Some(outcome) = &attempt.outcome else {
            continue;
        };
        if outcome.fixture
            || outcome.status != ChannelOutcomeStatus::Observed
            || outcome
                .raw_answer
                .as_ref()
                .is_none_or(|answer| answer.trim().is_empty())
            || outcome
                .connector_version
                .as_ref()
                .is_none_or(|version| version.is_empty() || version.starts_with("fixture"))
            || !attempt.received_at.is_some_and(|received| {
                attempt.claimed_at <= outcome.occurred_at
                    && *scheduled_at <= outcome.occurred_at
                    && outcome.occurred_at <= received
                    && received <= as_of
                    && *scheduled_at <= received
            })
        {
            continue;
        }
        let expected_question_hash = sha256_hex(question.as_bytes());
        let valid_proofs: Vec<_> = outcome
            .runner_evidence
            .iter()
            .filter(|proof| {
                proof.get("kind").and_then(serde_json::Value::as_str)
                    == Some("official_search_observation")
                    && proof.get("target_id").and_then(serde_json::Value::as_str)
                        == Some(target.target_id.to_string().as_str())
                    && proof.get("account_id").and_then(serde_json::Value::as_str)
                        == Some(account_id.to_string().as_str())
                    && proof
                        .get("question_sha256")
                        .and_then(serde_json::Value::as_str)
                        == Some(expected_question_hash.as_str())
                    && proof.get("provider").and_then(serde_json::Value::as_str)
                        == Some(provider.as_str())
                    && proof.get("model").and_then(serde_json::Value::as_str)
                        == Some(model.as_str())
                    && proof.get("surface").and_then(serde_json::Value::as_str)
                        == Some(surface.as_str())
                    && proof.get("search_mode").and_then(serde_json::Value::as_str)
                        == Some(search_mode.as_str())
                    && proof
                        .get("protocol_version")
                        .and_then(serde_json::Value::as_str)
                        == Some(protocol_version.as_str())
                    && proof
                        .get("question_set_version")
                        .and_then(serde_json::Value::as_str)
                        == Some(question_set_version.as_str())
                    && proof.get("market").and_then(serde_json::Value::as_str)
                        == Some(market.as_str())
                    && proof.get("language").and_then(serde_json::Value::as_str)
                        == Some(language.as_str())
                    && proof.get("scheduled_at").and_then(|value| {
                        serde_json::from_value::<DateTime<Utc>>(value.clone()).ok()
                    }) == Some(*scheduled_at)
                    && proof
                        .get("sample_ordinal")
                        .and_then(serde_json::Value::as_u64)
                        == Some(*sample_ordinal as u64)
                    && proof.get("provenance").and_then(serde_json::Value::as_str) == Some("live")
                    && proof.get("disposition").and_then(serde_json::Value::as_str)
                        == Some("observed")
                    && proof["schema_version"] == "geo.measure.official_search.v4"
                    && proof
                        .get("search_event")
                        .and_then(serde_json::Value::as_object)
                        .is_some_and(|event| {
                            event.get("kind").and_then(serde_json::Value::as_str)
                                == Some("official_search_event")
                                && event.get("provenance").and_then(serde_json::Value::as_str)
                                    == Some("live")
                                && surface == "consumer_web"
                                && search_mode == "web_search"
                                && semantic_search_projection_valid(proof, outcome)
                                && event
                                    .get("observed_at")
                                    .and_then(|value| {
                                        serde_json::from_value::<DateTime<Utc>>(value.clone()).ok()
                                    })
                                    .is_some_and(|at| {
                                        at >= attempt.claimed_at && at <= outcome.occurred_at
                                    })
                        })
                    && proof.get("raw_answer").and_then(serde_json::Value::as_str)
                        == outcome.raw_answer.as_deref()
                    && proof
                        .get("connector_version")
                        .and_then(serde_json::Value::as_str)
                        == outcome.connector_version.as_deref()
            })
            .collect();
        if valid_proofs.len() != 1 {
            continue;
        }
        observations.push(OptimizationEligibleObservation {
            target_id: target.target_id,
            observation_id: attempt.attempt_id,
            question: binding.reference,
            protocol_comparison_key: target.input.comparison_key().unwrap_or_default(),
        });
    }
    Ok(OptimizationEligibleProjection {
        cycle_id: plan.cycle_id,
        observations,
    })
}

/// Re-check semantic provenance when projecting persisted evidence. This does
/// not interpret provider responses; only the authenticated extractor does.
fn semantic_search_projection_valid(proof: &serde_json::Value, outcome: &ChannelOutcome) -> bool {
    let event = &proof["search_event"];
    let label = |value: &serde_json::Value| {
        value.as_str().is_some_and(|text| {
            !text.trim().is_empty() && text.len() <= 200 && !text.chars().any(char::is_control)
        })
    };
    let digest = |value: &serde_json::Value| {
        value.as_str().is_some_and(|text| {
            text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    };
    if event["source"] != "browser_response_ai"
        || event["search_used"] != "yes"
        || event["extraction_prompt_version"] != crate::OBSERVATION_PROMPT_VERSION
        || event["request_model"] != proof["model"]
        || !label(&event["request_model"])
        || event["request_question_sha256"] != proof["question_sha256"]
        || !digest(&event["request_question_sha256"])
        || !label(&event["extraction_model"])
        || !digest(&event["source_sha256"])
    {
        return false;
    }
    let mut audits = outcome
        .runner_evidence
        .iter()
        .filter(|value| value["kind"] == "observation_extraction");
    let Some(audit) = audits.next() else {
        return false;
    };
    let Some(source_json) = audit["source_json"].as_str() else {
        return false;
    };
    audits.next().is_none()
        && source_json.len() <= 750_000
        && Some(sha256_hex(source_json.as_bytes()).as_str()) == event["source_sha256"].as_str()
        && serde_json::from_str::<serde_json::Value>(source_json)
            .is_ok_and(|source| source.is_object() && source["messages"].is_array())
        && audit["method"] == "llm_grounded"
        && audit["model"] == event["extraction_model"]
        && audit["prompt_version"] == event["extraction_prompt_version"]
        && audit["source_sha256"] == event["source_sha256"]
        && matches!(
            audit["surface"].as_str(),
            Some("signed_in_browser" | "model_api")
        )
        && audit["refs"]
            .as_array()
            .is_some_and(|refs| !refs.is_empty())
}

#[async_trait]
pub trait ChannelJobRepository:
    crate::BrowserOperationRepository
    + crate::AccountNetworkBindingRepository
    + crate::OperatorLoginQueueRepository
    + Send
    + Sync
{
    async fn get_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
    ) -> Result<PublicationWithdrawal, AppError>;
    async fn scan_withdrawals(
        &self,
        after_attempt_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<PublicationWithdrawal>, AppError>;
    async fn resolve_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
    ) -> Result<PublicationWithdrawal, AppError>;
    async fn claim_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
        execution_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<PublicationWithdrawal, AppError>;
    async fn finish_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
        execution_id: Uuid,
        evidence: serde_json::Value,
        received_at: DateTime<Utc>,
    ) -> Result<PublicationWithdrawal, AppError>;
    async fn replay_measurement_plan(
        &self,
        scope: &TenantScope,
        key: &str,
        request_hash: &str,
    ) -> Result<Option<StandaloneMeasurementPlan>, AppError>;
    async fn create_measurement_plan(
        &self,
        scope: &TenantScope,
        key: &str,
        request_hash: &str,
        plan: StandaloneMeasurementPlan,
    ) -> Result<StandaloneMeasurementPlan, AppError> {
        self.accept_measurement_plan(scope, key, request_hash, plan, None)
            .await
    }
    async fn accept_measurement_plan(
        &self,
        scope: &TenantScope,
        key: &str,
        request_hash: &str,
        plan: StandaloneMeasurementPlan,
        origin: Option<RunId>,
    ) -> Result<StandaloneMeasurementPlan, AppError>;
    async fn measurement_receipts(
        &self,
        scope: &TenantScope,
        runs: &[RunId],
    ) -> Result<Vec<MeasurementRunReceipt>, AppError>;
    async fn get_measurement_plan(
        &self,
        scope: &TenantScope,
        plan_id: Uuid,
    ) -> Result<Option<StandaloneMeasurementPlan>, AppError>;
    /// Newest-first keyset page by (created_at DESC, plan_id DESC).
    /// The exclusive UUID cursor must identify a plan in the same project.
    async fn list_measurement_plans(
        &self,
        scope: &TenantScope,
        after_plan_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<StandaloneMeasurementPlan>, AppError>;
    /// Newest-first keyset page of plans containing an immutable target bound
    /// to optimization. Excluded-only plan IDs must never become AI cursors.
    async fn list_optimization_measurement_plans(
        &self,
        scope: &TenantScope,
        after_plan_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<StandaloneMeasurementPlan>, AppError>;
    /// Atomically insert durable targets and mark their outbox commands materialized.
    /// This does not reserve an account, claim an attempt, or send externally.
    async fn materialize_pending_commands(
        &self,
        after_command_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<ChannelDispatchCandidate>, AppError>;
    /// Trusted in-memory equivalent; no cross-repository atomicity is implied.
    async fn insert_generated_target(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
        command_id: Uuid,
        target: ChannelTarget,
    ) -> Result<ChannelTarget, AppError>;
    /// A reversible, operator-wide account reservation before browser startup.
    /// Expiry must be bounded; a stale holder cannot claim after its expiry.
    async fn reserve_account(
        &self,
        scope: &TenantScope,
        account_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
        expires_at: DateTime<Utc>,
    ) -> Result<(), AppError>;
    async fn release_account(
        &self,
        scope: &TenantScope,
        account_id: Uuid,
        reservation_id: Uuid,
    ) -> Result<(), AppError>;
    /// Atomically validates a live owned reservation and makes the irreversible
    /// one-shot claim. Once claimed, timeout/crash is unknown, not retryable.
    async fn claim_reserved(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<(ChannelTarget, ChannelAttempt), AppError>;
    /// Keyset page of due, never-attempted targets. `after_target_id` is an
    /// exclusive UUID cursor; callers must continue after the last returned ID
    /// even when dispatch defers that target.
    async fn scan_pending(
        &self,
        after_target_id: Option<Uuid>,
        as_of: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<ChannelDispatchCandidate>, AppError>;
    async fn create_plan(
        &self,
        scope: &TenantScope,
        plan: ChannelPlan,
    ) -> Result<ChannelPlan, AppError>;
    async fn get_plan(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
    ) -> Result<Option<ChannelPlan>, AppError>;
    /// Atomic one-shot claim. A publication with an unresolved attempt cannot
    /// be claimed again; lookup must reconcile it first.
    async fn claim(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<(ChannelTarget, ChannelAttempt), AppError>;
    async fn finish(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        outcome: ChannelOutcome,
        received_at: DateTime<Utc>,
    ) -> Result<ChannelTargetView, AppError>;
    /// Save an opaque encrypted execution envelope on the original publication
    /// attempt before its outcome. Identical retries are safe; different bytes
    /// cannot replace an existing binding, including after the attempt finishes.
    async fn store_publication_binding(
        &self,
        _scope: &TenantScope,
        _target_id: Uuid,
        _attempt_id: Uuid,
        _binding: ChannelSecret,
    ) -> Result<(), AppError> {
        Err(AppError::capability_missing(
            "publication execution binding storage unavailable",
        ))
    }
    /// Internal-only read; this secret must never be serialized into HTTP views.
    async fn get_publication_binding(
        &self,
        _scope: &TenantScope,
        _target_id: Uuid,
        _attempt_id: Uuid,
    ) -> Result<Option<ChannelSecret>, AppError> {
        Err(AppError::capability_missing(
            "publication execution binding storage unavailable",
        ))
    }
    async fn get_target(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
    ) -> Result<ChannelTargetView, AppError>;
    async fn cycle_inputs(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
        as_of: DateTime<Utc>,
    ) -> Result<ChannelCycleInputs, AppError>;
}

fn scope_key(scope: &TenantScope) -> Result<(Uuid, Uuid, Uuid), AppError> {
    Ok((
        scope.operator_id.as_uuid(),
        scope.tenant_id.as_uuid(),
        scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?
            .as_uuid(),
    ))
}

pub fn frozen_cycle_inputs(
    plan: &ChannelPlan,
    attempts: &HashMap<Uuid, Vec<ChannelAttempt>>,
    as_of: DateTime<Utc>,
) -> ChannelCycleInputs {
    let evidence = |target_id: Uuid, attempt: &ChannelAttempt| {
        attempt
            .outcome
            .as_ref()
            .map(|outcome| ReportEvidenceReference {
                evidence_id: attempt.attempt_id,
                kind: if matches!(
                    outcome.status,
                    ChannelOutcomeStatus::Observed | ChannelOutcomeStatus::Refused
                ) && !outcome.fixture
                {
                    "observation".into()
                } else if outcome.status == ChannelOutcomeStatus::Verified && !outcome.fixture {
                    "public_verification".into()
                } else if outcome.status == ChannelOutcomeStatus::Published && !outcome.fixture {
                    "publication_receipt".into()
                } else {
                    "channel_execution".into()
                },
                resource_id: target_id,
                resource_version: outcome.connector_version.clone(),
                occurred_at: Some(outcome.occurred_at),
                received_at: attempt.received_at,
                summary: outcome
                    .detail
                    .clone()
                    .unwrap_or_else(|| format!("{:?}", outcome.status)),
            })
    };
    let mut publications = Vec::new();
    let mut measurements = Vec::new();
    for target in &plan.targets {
        let eligible: Vec<_> = attempts
            .get(&target.target_id)
            .into_iter()
            .flatten()
            .filter(|attempt| attempt.claimed_at <= as_of)
            .collect();
        let last = eligible.last().copied();
        let known = last.filter(|attempt| attempt.received_at.is_some_and(|at| at <= as_of));
        let outcome = known.and_then(|attempt| attempt.outcome.as_ref());
        let refs = known
            .and_then(|attempt| evidence(target.target_id, attempt))
            .into_iter()
            .collect();
        match &target.input {
            ChannelTargetInput::Publish { platform, .. }
            | ChannelTargetInput::GeneratedPublish { platform, .. } => {
                publications.push(ReportPublicationTarget {
                    target_id: target.target_id,
                    platform_id: platform.clone(),
                    status: match outcome.map(|value| value.status) {
                        Some(ChannelOutcomeStatus::Verified) => ReportPublicationStatus::Verified,
                        Some(ChannelOutcomeStatus::Published) => ReportPublicationStatus::Published,
                        Some(ChannelOutcomeStatus::Failed) => ReportPublicationStatus::Failed,
                        Some(
                            ChannelOutcomeStatus::LoginRequired | ChannelOutcomeStatus::Unsupported,
                        ) => ReportPublicationStatus::Deferred,
                        Some(ChannelOutcomeStatus::Unknown) => ReportPublicationStatus::Unknown,
                        _ if last.is_some() => ReportPublicationStatus::Unknown,
                        _ => ReportPublicationStatus::Planned,
                    },
                    reason: outcome.and_then(|o| o.detail.clone()),
                    evidence: refs,
                })
            }
            ChannelTargetInput::Measure {
                scheduled_at,
                question_binding,
                ..
            } => measurements.push(ReportMeasurementTarget {
                target_id: target.target_id,
                comparison_key: target.input.comparison_key().unwrap_or_default(),
                question_binding: question_binding.clone(),
                scheduled_at: *scheduled_at,
                status: match outcome.map(|value| value.status) {
                    Some(ChannelOutcomeStatus::Observed) => ReportMeasurementStatus::Observed,
                    Some(ChannelOutcomeStatus::Refused) => ReportMeasurementStatus::Refused,
                    Some(
                        ChannelOutcomeStatus::Missing
                        | ChannelOutcomeStatus::Unsupported
                        | ChannelOutcomeStatus::LoginRequired,
                    ) => ReportMeasurementStatus::Missing,
                    _ if last.is_some() => ReportMeasurementStatus::Missing,
                    _ => ReportMeasurementStatus::Pending,
                },
                missing_reason: outcome.and_then(|o| o.detail.clone()),
                evidence: refs,
            }),
        }
    }
    let pub_count = publications.len() as u64;
    let measure_count = measurements.len() as u64;
    ChannelCycleInputs {
        manifests: vec![
            ReportManifestRef {
                kind: ReportManifestKind::Distribution,
                manifest_id: plan.plan_id,
                revision: plan.revision,
                sealed: true,
                expected_count: Some(pub_count),
            },
            ReportManifestRef {
                kind: ReportManifestKind::Measurement,
                manifest_id: plan.plan_id,
                revision: plan.revision,
                sealed: true,
                expected_count: Some(measure_count),
            },
        ],
        publications: Some(publications),
        measurements: Some(measurements),
    }
}

#[derive(Default, Clone)]
pub struct MemoryChannelJobRepository(
    Arc<Mutex<HashMap<ChannelScopeKey, MemoryCycle>>>,
    pub(crate) Arc<Mutex<HashMap<AccountReservationKey, AccountReservation>>>,
    pub(crate) Arc<Mutex<HashMap<Uuid, crate::BrowserOperation>>>,
    pub(crate) Arc<Mutex<crate::account_networks::MemoryAccountNetworks>>,
    pub(crate) Arc<Mutex<HashMap<Uuid, crate::OperatorLoginQueue>>>,
    Option<Arc<dyn crate::ContentDistributionRequestRepository>>,
);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ChannelOwner {
    Cycle(Uuid),
    Measurement(Uuid),
}

type ChannelScopeKey = (Uuid, Uuid, Uuid, ChannelOwner);
type AccountReservationKey = (Uuid, Uuid);
type AccountReservation = (Uuid, DateTime<Utc>);

#[async_trait]
impl crate::AccountNetworkBindingRepository for MemoryChannelJobRepository {
    async fn set_project_network_defaults(
        &self,
        scope: &TenantScope,
        expected: Option<&crate::ChannelSettingsRecord>,
        record: &crate::ChannelSettingsRecord,
        updates: &[crate::ProjectNetworkBindingUpdate],
        channels: &dyn crate::ChannelRepository,
        _at: DateTime<Utc>,
    ) -> Result<crate::ChannelSettings, AppError> {
        let _gates = self.1.lock().await;
        let operations = self.2.lock().await;
        let mut networks = self.3.lock().await;
        let project = scope
            .project_id
            .ok_or_else(|| AppError::forbidden("project scope required"))?;
        if record.settings.project_id != project {
            return Err(AppError::forbidden("settings outside project"));
        }
        let changed = expected
            .and_then(|e| e.proxy.as_ref())
            .map(ChannelSecret::encrypted_bytes)
            != record.proxy.as_ref().map(ChannelSecret::encrypted_bytes);
        let mut required = std::collections::HashSet::new();
        if changed {
            for head in networks.heads.values() {
                let desired = head.pending.as_ref().unwrap_or(&head.active);
                if desired.scope.operator_id == scope.operator_id
                    && desired.scope.tenant_id == Some(scope.tenant_id)
                    && desired.scope.project_id == Some(project)
                    && matches!(
                        desired.source,
                        crate::AccountNetworkSource::ProjectDefault { .. }
                    )
                {
                    required.insert(desired.scope.account_id);
                }
            }
            for account in channels.list_accounts(scope).await? {
                if account.owner_kind == crate::ChannelOwnerKind::Customer
                    && !networks
                        .heads
                        .contains_key(&(scope.operator_id.as_uuid(), account.account_id))
                    && operations.values().any(|op| {
                        op.scope.operator_id == scope.operator_id
                            && op.owns_account(account.account_id)
                            && op.state != crate::BrowserOperationState::Disposed
                    })
                    && channels
                        .get_account(scope, account.account_id)
                        .await?
                        .proxy
                        .is_none()
                {
                    required.insert(account.account_id);
                }
            }
        }
        let supplied: std::collections::HashSet<_> =
            updates.iter().map(|u| u.binding.scope.account_id).collect();
        if required != supplied || supplied.len() != updates.len() {
            return Err(AppError::conflict("inherited account network set changed"));
        }
        let mut staged = networks.clone();
        for update in updates {
            let binding = &update.binding;
            if binding.scope.operator_id != scope.operator_id
                || binding.scope.tenant_id != Some(scope.tenant_id)
                || binding.scope.project_id != Some(project)
                || binding.source
                    != (crate::AccountNetworkSource::ProjectDefault {
                        settings_updated_at: Some(record.settings.updated_at),
                    })
            {
                return Err(AppError::conflict("project default binding differs"));
            }
            channels
                .validate_account_network_assignment(
                    &binding.scope,
                    &crate::AccountNetworkSource::LegacySnapshot,
                )
                .await?;
            let active_op = operations
                .values()
                .find(|op| {
                    op.scope.operator_id == scope.operator_id
                        && op.owns_account(binding.scope.account_id)
                        && op.state != crate::BrowserOperationState::Disposed
                })
                .map(|op| op.operation_id);
            staged.set(
                &binding.scope,
                update.expected_version,
                binding,
                update.legacy.as_ref(),
                active_op,
            )?;
        }
        channels
            .compare_set_network_settings(scope, expected, record)
            .await?;
        *networks = staged;
        Ok(record.settings.clone())
    }
    async fn get_account_network(
        &self,
        scope: &crate::AccountNetworkScope,
    ) -> Result<Option<crate::AccountNetworkBindings>, AppError> {
        let _gates = self.1.lock().await;
        let operations = self.2.lock().await;
        let networks = self.3.lock().await;
        let key = (scope.operator_id.as_uuid(), scope.account_id);
        match networks.heads.get(&key) {
            Some(head) if &head.active.scope != scope => {
                Err(AppError::forbidden("network account scope differs"))
            }
            Some(head) => {
                let mut head = head.clone();
                head.busy = operations.values().any(|op| {
                    op.scope.operator_id == scope.operator_id
                        && op.owns_account(scope.account_id)
                        && op.state != crate::BrowserOperationState::Disposed
                });
                Ok(Some(head))
            }
            None => Ok(None),
        }
    }
    async fn get_network_binding(
        &self,
        scope: &crate::AccountNetworkScope,
        id: Uuid,
    ) -> Result<crate::AccountNetworkBinding, AppError> {
        self.3
            .lock()
            .await
            .bindings
            .get(&id)
            .filter(|b| &b.scope == scope)
            .cloned()
            .ok_or_else(|| AppError::not_found("network binding not found"))
    }
    #[allow(clippy::too_many_arguments)]
    async fn set_account_network_with_metadata(
        &self,
        scope: &crate::AccountNetworkScope,
        expected: Option<i64>,
        binding: &crate::AccountNetworkBinding,
        legacy: Option<&crate::LegacyNetworkBootstrap>,
        metadata: Option<&crate::AccountNetworkMetadataUpdate>,
        channels: &dyn crate::ChannelRepository,
        _at: DateTime<Utc>,
    ) -> Result<crate::AccountNetworkBindings, AppError> {
        crate::validate_network_binding(scope, binding)?;
        let _gates = self.1.lock().await;
        let operations = self.2.lock().await;
        let mut networks = self.3.lock().await;
        channels
            .validate_account_network_assignment(scope, &binding.source)
            .await?;
        let active_op = operations.values().find(|op| {
            op.scope.operator_id == scope.operator_id
                && op.owns_account(scope.account_id)
                && op.state != crate::BrowserOperationState::Disposed
        });
        let mut staged = networks.clone();
        let result = staged.set(
            scope,
            expected,
            binding,
            legacy,
            active_op.map(|op| op.operation_id),
        )?;
        if let Some(metadata) = metadata {
            channels.save_network_metadata(scope, metadata).await?;
        }
        *networks = staged;
        Ok(result)
    }
}

#[async_trait]
impl crate::BrowserOperationRepository for MemoryChannelJobRepository {
    async fn claim_browser_start(
        &self,
        scope: &crate::BrowserOperationScope,
        id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<Option<crate::BrowserOperation>, AppError> {
        let _gates = self.1.lock().await;
        let mut operations = self.2.lock().await;
        let op = operations
            .get_mut(&id)
            .ok_or_else(|| AppError::not_found("browser operation not found"))?;
        if &op.scope != scope {
            return Err(AppError::forbidden("browser ownership scope mismatch"));
        }
        if op.state == crate::BrowserOperationState::StartRequested {
            return Ok(None);
        }
        if op.state != crate::BrowserOperationState::Prepared {
            return Err(AppError::conflict("browser cannot start"));
        }
        op.transition(scope, crate::BrowserOperationTransition::Start, at)?;
        Ok(Some(op.clone()))
    }
    async fn get_account_browser_operation(
        &self,
        operator: crate::OperatorId,
        account_id: Uuid,
    ) -> Result<Option<crate::BrowserOperation>, AppError> {
        Ok(self
            .2
            .lock()
            .await
            .values()
            .find(|op| {
                op.scope.operator_id == operator
                    && op.owns_account(account_id)
                    && op.state != crate::BrowserOperationState::Disposed
            })
            .cloned())
    }
    async fn save_owned_login_session(
        &self,
        scope: &crate::BrowserOperationScope,
        operation_id: Uuid,
        storage: &crate::VerifiedLoginStorage,
        channels: &dyn crate::ChannelRepository,
        at: DateTime<Utc>,
    ) -> Result<(), AppError> {
        let mut gates = self.1.lock().await;
        let mut operations = self.2.lock().await;
        let op = operations
            .get(&operation_id)
            .ok_or_else(|| AppError::not_found("browser operation not found"))?;
        op.validate_login_commit(scope, storage)?;
        if !gates
            .get(&(scope.operator_id.as_uuid(), op.account_id))
            .is_some_and(|(owner, _)| *owner == op.reservation_id)
        {
            return Err(AppError::conflict("login account gate differs"));
        }
        let networks = self.3.lock().await;
        if let Some(reconnect) = &storage.reconnect {
            let key = (scope.operator_id.as_uuid(), storage.account_id);
            if !gates
                .get(&key)
                .is_some_and(|(owner, expiry)| *owner == reconnect.reservation_id && *expiry > at)
                || operations.values().any(|other| {
                    other.scope.operator_id == scope.operator_id
                        && other.owns_account(storage.account_id)
                        && other.state != crate::BrowserOperationState::Disposed
                })
            {
                return Err(AppError::conflict("reconnect account is in use"));
            }
            if !networks.heads.get(&key).is_some_and(|head| {
                head.active.binding_id == reconnect.network_binding_id
                    && head.active.scope.tenant_id == Some(storage.secret_scope.tenant_id)
                    && head.active.scope.project_id == storage.secret_scope.project_id
            }) {
                return Err(AppError::conflict("reconnect account network changed"));
            }
        }
        // Disposal takes these exact locks. Verification may finish after cancel,
        // but its credential write cannot pass the terminal state boundary.
        channels.save_verified_login_storage(storage, at).await?;
        if storage.reconnect.is_some() {
            gates.insert(
                (scope.operator_id.as_uuid(), storage.account_id),
                (op.reservation_id, op.expires_at),
            );
        }
        let op = operations
            .get_mut(&operation_id)
            .expect("validated operation");
        op.login_verified_at.get_or_insert(at);
        op.login_verified_account_id = Some(storage.account_id);
        Ok(())
    }
    async fn browser_operation_exists(
        &self,
        operator: crate::OperatorId,
        session_id: Uuid,
    ) -> Result<bool, AppError> {
        Ok(self
            .2
            .lock()
            .await
            .values()
            .any(|op| op.scope.operator_id == operator && op.session_id == session_id))
    }
    async fn get_active_browser_operation(
        &self,
        scope: &crate::BrowserOperationScope,
        account_id: Uuid,
    ) -> Result<Option<crate::BrowserOperation>, AppError> {
        Ok(self
            .2
            .lock()
            .await
            .values()
            .find(|op| {
                &op.scope == scope
                    && op.owns_account(account_id)
                    && op.state != crate::BrowserOperationState::Disposed
            })
            .cloned())
    }
    async fn begin_browser_operation(
        &self,
        scope: &crate::BrowserOperationScope,
        input: &crate::BeginBrowserOperation,
        at: DateTime<Utc>,
    ) -> Result<crate::BrowserOperation, AppError> {
        let mut gates = self.1.lock().await;
        let mut operations = self.2.lock().await;
        let networks = self.3.lock().await;
        let operation = prepare_memory_browser(scope, input, at, &gates, &operations, &networks)?;
        if let std::collections::hash_map::Entry::Vacant(entry) =
            operations.entry(operation.operation_id)
        {
            gates.insert(
                (scope.operator_id.as_uuid(), input.account_id),
                (operation.reservation_id, input.expires_at),
            );
            entry.insert(operation.clone());
        }
        Ok(operation)
    }
    async fn get_browser_operation(
        &self,
        scope: &crate::BrowserOperationScope,
        id: Uuid,
    ) -> Result<Option<crate::BrowserOperation>, AppError> {
        Ok(self
            .2
            .lock()
            .await
            .get(&id)
            .filter(|op| &op.scope == scope)
            .cloned())
    }
    async fn list_due_browser_operations(
        &self,
        at: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<crate::BrowserOperation>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request("invalid browser scan limit"));
        }
        let mut found: Vec<_> = self
            .2
            .lock()
            .await
            .values()
            .filter(|op| {
                op.state != crate::BrowserOperationState::Disposed && op.next_check_at <= at
            })
            .cloned()
            .collect();
        found.sort_by_key(|op| (op.next_check_at, op.operation_id));
        found.truncate(limit);
        Ok(found)
    }
    async fn transition_browser_operation(
        &self,
        scope: &crate::BrowserOperationScope,
        id: Uuid,
        action: crate::BrowserOperationTransition,
        at: DateTime<Utc>,
    ) -> Result<crate::BrowserOperation, AppError> {
        let mut gates = self.1.lock().await;
        let mut operations = self.2.lock().await;
        let op = operations
            .get_mut(&id)
            .ok_or_else(|| AppError::not_found("browser operation not found"))?;
        let was_disposed = op.state == crate::BrowserOperationState::Disposed;
        op.transition(scope, action, at)?;
        let result = op.clone();
        if !was_disposed && result.state == crate::BrowserOperationState::Disposed {
            for account_id in [Some(result.account_id), result.login_verified_account_id]
                .into_iter()
                .flatten()
                .collect::<std::collections::HashSet<_>>()
            {
                let key = (scope.operator_id.as_uuid(), account_id);
                let another_owner = operations.values().any(|other| {
                    other.operation_id != id
                        && other.scope.operator_id == scope.operator_id
                        && other.owns_account(account_id)
                        && other.state != crate::BrowserOperationState::Disposed
                });
                if !another_owner
                    && gates
                        .get(&key)
                        .is_some_and(|(owner, _)| *owner == result.reservation_id)
                {
                    gates.remove(&key);
                    let mut networks = self.3.lock().await;
                    if let Some(head) = networks.heads.get_mut(&key) {
                        if let Some(pending) = head.pending.take() {
                            head.active = pending;
                            head.version += 1;
                        }
                        head.busy = false;
                    }
                }
            }
        }
        Ok(result)
    }
}

pub(crate) fn prepare_memory_browser(
    scope: &crate::BrowserOperationScope,
    input: &crate::BeginBrowserOperation,
    at: DateTime<Utc>,
    gates: &HashMap<AccountReservationKey, AccountReservation>,
    operations: &HashMap<Uuid, crate::BrowserOperation>,
    networks: &crate::account_networks::MemoryAccountNetworks,
) -> Result<crate::BrowserOperation, AppError> {
    let mut operation = crate::BrowserOperation::prepare(scope, input, at)?;
    if let Some(existing) = operations.get(&input.operation_id) {
        operation.replay_network(input.network_selection.as_ref(), existing)?;
        return if existing.matches_begin(&operation) {
            Ok(existing.clone())
        } else {
            Err(AppError::conflict("browser operation differs"))
        };
    }
    let key = (scope.operator_id.as_uuid(), input.account_id);
    if input.expires_at <= at {
        return Err(AppError::invalid_request(
            "browser ownership deadline elapsed",
        ));
    }
    if operations.values().any(|op| {
        op.session_id == input.session_id
            || (op.scope.operator_id == scope.operator_id
                && op.owns_account(input.account_id)
                && op.state != crate::BrowserOperationState::Disposed)
    }) {
        return Err(AppError::conflict("browser ownership busy"));
    }
    match (input.reservation_id, gates.get(&key)) {
        (Some(owner), Some((existing, expiry))) if owner == *existing && *expiry > at => {}
        (None, None) => {}
        (None, Some((_, expiry))) if *expiry <= at => {}
        _ => return Err(AppError::conflict("channel account preflight busy")),
    }
    if let Some(selection) = &input.network_selection {
        let head = networks
            .heads
            .get(&key)
            .filter(|h| h.active.scope == selection.scope)
            .ok_or_else(|| AppError::conflict("account network is not initialized"))?;
        let binding = match selection.historical_binding_id {
            Some(id) => networks
                .bindings
                .get(&id)
                .ok_or_else(|| AppError::not_found("historical network binding not found"))?,
            None => &head.active,
        };
        operation.pin_network(selection, binding)?;
    }
    Ok(operation)
}

#[derive(Default)]
struct MemoryCycle {
    plan: Option<ChannelPlan>,
    measurement: Option<StandaloneMeasurementPlan>,
    measurement_request: Option<(String, String)>,
    measurement_origin: Option<RunId>,
    generated: HashMap<Uuid, ChannelTarget>,
    attempts: HashMap<Uuid, Vec<ChannelAttempt>>,
    publication_bindings: HashMap<Uuid, ChannelSecret>,
    withdrawals: HashMap<Uuid, PublicationWithdrawal>,
    publication_send: HashMap<Uuid, crate::publication_send_authorization::MemorySendRegistration>,
}

impl MemoryCycle {
    fn target(&self, id: Uuid) -> Option<&ChannelTarget> {
        self.generated.get(&id).or_else(|| {
            self.plan
                .as_ref()
                .and_then(|plan| plan.targets.iter().find(|target| target.target_id == id))
                .or_else(|| {
                    self.measurement
                        .as_ref()
                        .and_then(|plan| plan.targets.iter().find(|target| target.target_id == id))
                })
        })
    }

    fn targets(&self) -> impl Iterator<Item = &ChannelTarget> {
        self.generated
            .values()
            .chain(self.plan.iter().flat_map(|plan| plan.targets.iter()))
            .chain(self.measurement.iter().flat_map(|plan| plan.targets.iter()))
    }
}

impl MemoryChannelJobRepository {
    pub fn with_withdrawal_requests(
        mut self,
        requests: Arc<dyn crate::ContentDistributionRequestRepository>,
    ) -> Self {
        self.5 = Some(requests);
        self
    }
    /// Internal trusted preflight only. This lock is shared with `finish`, so
    /// completion cannot race a successful registration or a send grant.
    pub(crate) async fn register_rich_send(
        &self,
        scope: &TenantScope,
        request: &crate::RegisterPublicationSend,
    ) -> Result<(), AppError> {
        let key = scope_key(scope)?;
        let mut all = self.0.lock().await;
        let cycle = all
            .iter_mut()
            .find(|((o, t, p, _), cycle)| {
                (*o, *t, *p) == key && cycle.target(request.target_id).is_some()
            })
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("publication target not found"))?;
        let target = cycle
            .target(request.target_id)
            .ok_or_else(|| AppError::not_found("publication target not found"))?;
        if !matches!(
            &target.input,
            ChannelTargetInput::GeneratedPublish {
                rich_payload: Some(_),
                ..
            }
        ) || target.input.account_id() != request.account_id
        {
            return Err(AppError::conflict("publication preflight target differs"));
        }
        let attempt = cycle
            .attempts
            .get(&request.target_id)
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.attempt_id == request.attempt_id)
            })
            .ok_or_else(|| AppError::not_found("publication attempt not found"))?;
        if attempt.outcome.is_some() || attempt.received_at.is_some() {
            return Err(AppError::conflict("publication attempt already completed"));
        }
        let binding = cycle
            .publication_bindings
            .get(&request.attempt_id)
            .ok_or_else(|| AppError::conflict("preflight binding is unavailable"))?;
        if sha256_hex(binding.encrypted_bytes()) != request.encrypted_binding_sha256 {
            return Err(AppError::conflict("preflight binding identity differs"));
        }
        if let Some(registered) = cycle.publication_send.get(&request.attempt_id) {
            return if registered.session_id == request.runner_session_id
                && registered.deadline == request.send_not_after
                && registered.binding_sha256 == request.encrypted_binding_sha256
            {
                Ok(())
            } else {
                Err(AppError::conflict(
                    "publication preflight already registered",
                ))
            };
        }
        let now = Utc::now();
        if request.runner_session_id.is_nil()
            || request.attempt_id.is_nil()
            || request.send_not_after <= now
            || request.send_not_after > now + chrono::Duration::minutes(5)
            || request.send_not_after <= attempt.claimed_at
            || attempt.claimed_at > now
            || now - attempt.claimed_at > chrono::Duration::minutes(5)
        {
            return Err(AppError::conflict(
                "publication preflight deadline or session invalid",
            ));
        }
        cycle.publication_send.insert(
            request.attempt_id,
            crate::publication_send_authorization::MemorySendRegistration {
                session_id: request.runner_session_id,
                deadline: request.send_not_after,
                binding_sha256: request.encrypted_binding_sha256.clone(),
                send_authorized_at: None,
            },
        );
        Ok(())
    }

    /// Called only while the common project and media guards are held; all
    /// immutable payload and actual byte identities have been checked before
    /// taking this short ledger lock. No I/O may occur under the ledger lock.
    pub(crate) async fn authorize_rich_send(
        &self,
        scope: &TenantScope,
        expected: &crate::AuthorizePublicationSend,
        bundle: &crate::PublicationBundle,
        verified: &[crate::ContentMediaBinding],
    ) -> Result<crate::PublicationSendDecision, AppError> {
        let key = scope_key(scope)?;
        let mut all = self.0.lock().await;
        let cycle = all
            .iter_mut()
            .find(|((o, t, p, _), cycle)| {
                (*o, *t, *p) == key && cycle.target(expected.target_id).is_some()
            })
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("publication target not found"))?;
        let target = cycle
            .target(expected.target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("publication target not found"))?;
        let ChannelTargetInput::GeneratedPublish {
            content_revision_id,
            variant_id,
            publication_intent_id,
            account_id,
            platform,
            placement_slot,
            title,
            body,
            body_sha256,
            payload_hash,
            distribution_target_id,
            origin_request_id,
            rich_payload: Some(frozen),
            ..
        } = &target.input
        else {
            return Err(AppError::conflict(
                "only a frozen rich publication may be authorized",
            ));
        };
        let attempt = cycle
            .attempts
            .get(&expected.target_id)
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.attempt_id == expected.attempt_id)
            })
            .ok_or_else(|| AppError::not_found("publication attempt not found"))?;
        let registered = cycle
            .publication_send
            .get(&expected.attempt_id)
            .ok_or_else(|| AppError::conflict("publication preflight is unregistered"))?;
        if attempt.outcome.is_some()
            || attempt.received_at.is_some()
            || *account_id != expected.account_id
            || registered.session_id != expected.runner_session_id
            || registered.binding_sha256 != expected.encrypted_binding_sha256
            || expected.publication_intent_id != *publication_intent_id
            || expected.payload_hash != *payload_hash
            || bundle.intent.intent_id != *publication_intent_id
            || bundle.intent.account_id != *account_id
            || bundle.intent.platform_id != *platform
            || bundle.intent.placement_slot != *placement_slot
            || bundle.intent.payload_hash != *payload_hash
            || bundle.variant.variant_id != *variant_id
            || bundle.variant.content_revision_id != *content_revision_id
            || bundle.variant.placement_slot != *placement_slot
            || bundle.variant.title != *title
            || bundle.variant.markdown != *body
            || bundle.variant.rich_payload.as_ref() != Some(frozen)
            || bundle.revision.revision_id != *content_revision_id
            || bundle.revision.document != frozen.document
            || bundle.command.command_id != expected.target_id
            || bundle.command.target_id != *distribution_target_id
            || (match &bundle.origin {
                crate::PublicationOrigin::ContentRequest { request } => {
                    Some(request.request_id) != *origin_request_id
                }
                crate::PublicationOrigin::CoverageTarget { .. } => origin_request_id.is_some(),
            })
            || bundle.command.fixture
            || crate::sha256_hex(body.as_bytes()) != *body_sha256
            || cycle
                .publication_bindings
                .get(&expected.attempt_id)
                .is_none_or(|binding| {
                    sha256_hex(binding.encrypted_bytes()) != expected.encrypted_binding_sha256
                })
        {
            return Err(AppError::conflict(
                "publication frozen intent or attempt differs",
            ));
        }
        bundle.validate_origin()?;
        crate::validate_rich_publication_payload(&bundle.variant)?;
        for item in &frozen.media {
            if !verified.iter().any(|binding| {
                binding.binding_id == item.binding_id
                    && binding.image.key == item.object
                    && binding.image.media_type == item.media_type
                    && binding.image.byte_len == item.byte_len
                    && binding.image.width == item.width
                    && binding.image.height == item.height
            }) {
                return Err(AppError::conflict("publication media grant differs"));
            }
        }
        if registered.send_authorized_at.is_some() {
            return Ok(crate::PublicationSendDecision::AlreadyConsumed);
        }
        let now = Utc::now();
        if now > registered.deadline || now < attempt.claimed_at {
            return Err(AppError::conflict("publication send authorization expired"));
        }
        let deadline = registered.deadline;
        cycle
            .publication_send
            .get_mut(&expected.attempt_id)
            .expect("checked registered send")
            .send_authorized_at = Some(now);
        Ok(crate::PublicationSendDecision::Granted(
            crate::PublicationSendGrant {
                attempt_id: expected.attempt_id,
                runner_session_id: expected.runner_session_id,
                payload_hash: payload_hash.clone(),
                send_not_after: deadline,
            },
        ))
    }
}

#[async_trait]
impl ChannelJobRepository for MemoryChannelJobRepository {
    async fn get_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
    ) -> Result<PublicationWithdrawal, AppError> {
        let key = scope_key(scope)?;
        self.0
            .lock()
            .await
            .iter()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .find_map(|(_, cycle)| cycle.withdrawals.get(&attempt_id).cloned())
            .ok_or_else(|| AppError::not_found("publication withdrawal not found"))
    }

    async fn scan_withdrawals(
        &self,
        after_attempt_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<PublicationWithdrawal>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request("invalid withdrawal page size"));
        }
        let mut all = self.0.lock().await;
        let mut rows: Vec<_> = all
            .values_mut()
            .flat_map(|cycle| cycle.withdrawals.values_mut())
            .filter_map(|row| {
                if row.state == PublicationWithdrawalState::Claimed
                    && row
                        .claimed_at
                        .is_some_and(|at| at + CHANNEL_EXECUTION_LEASE <= Utc::now())
                {
                    row.state = PublicationWithdrawalState::Unknown;
                    row.error_code = Some("withdrawal_interrupted".into());
                }
                (after_attempt_id.is_none_or(|after| row.attempt_id > after)
                    && matches!(
                        row.state,
                        PublicationWithdrawalState::AwaitingPublication
                            | PublicationWithdrawalState::Ready
                    ))
                .then(|| row.clone())
            })
            .collect();
        rows.sort_by_key(|row| row.attempt_id);
        rows.truncate(limit);
        Ok(rows)
    }

    async fn resolve_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
    ) -> Result<PublicationWithdrawal, AppError> {
        let key = scope_key(scope)?;
        let mut all = self.0.lock().await;
        let cycle = all
            .iter_mut()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .find_map(|(_, cycle)| cycle.withdrawals.contains_key(&attempt_id).then_some(cycle))
            .ok_or_else(|| AppError::not_found("publication withdrawal not found"))?;
        let row = cycle.withdrawals.get(&attempt_id).expect("found");
        let target = cycle
            .target(row.target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("publication target not found"))?;
        let attempt = cycle
            .attempts
            .get(&row.target_id)
            .and_then(|rows| rows.iter().find(|a| a.attempt_id == attempt_id))
            .cloned()
            .ok_or_else(|| AppError::not_found("publication attempt not found"))?;
        let row = cycle.withdrawals.get_mut(&attempt_id).expect("found");
        resolve_publication_withdrawal(row, &target, &attempt)?;
        Ok(row.clone())
    }

    async fn claim_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
        execution_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<PublicationWithdrawal, AppError> {
        let reservations = self.1.lock().await;
        let key = scope_key(scope)?;
        let mut all = self.0.lock().await;
        let row = all
            .iter_mut()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .find_map(|(_, cycle)| cycle.withdrawals.get_mut(&attempt_id))
            .ok_or_else(|| AppError::not_found("publication withdrawal not found"))?;
        if row.state != PublicationWithdrawalState::Ready
            || row.execution_id.is_some()
            || !reservations
                .get(&(scope.operator_id.as_uuid(), row.account_id))
                .is_some_and(|(id, expiry)| *id == reservation_id && *expiry > at)
        {
            return Err(AppError::conflict(
                "withdrawal already claimed or reservation expired",
            ));
        }
        row.state = PublicationWithdrawalState::Claimed;
        row.execution_id = Some(execution_id);
        row.claimed_at = Some(at);
        Ok(row.clone())
    }

    async fn finish_withdrawal(
        &self,
        scope: &TenantScope,
        attempt_id: Uuid,
        execution_id: Uuid,
        evidence: serde_json::Value,
        received_at: DateTime<Utc>,
    ) -> Result<PublicationWithdrawal, AppError> {
        let key = scope_key(scope)?;
        let mut all = self.0.lock().await;
        let row = all
            .iter_mut()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .find_map(|(_, cycle)| cycle.withdrawals.get_mut(&attempt_id))
            .ok_or_else(|| AppError::not_found("publication withdrawal not found"))?;
        finish_publication_withdrawal(row, execution_id, evidence, received_at)?;
        Ok(row.clone())
    }
    async fn replay_measurement_plan(
        &self,
        scope: &TenantScope,
        key: &str,
        request_hash: &str,
    ) -> Result<Option<StandaloneMeasurementPlan>, AppError> {
        let identity = scope_key(scope)?;
        let all = self.0.lock().await;
        for ((o, t, p, _), entry) in all.iter() {
            if (*o, *t, *p) == identity
                && let Some((existing_key, hash)) = &entry.measurement_request
                && existing_key == key
            {
                return if hash == request_hash {
                    Ok(entry.measurement.clone())
                } else {
                    Err(AppError::conflict("measurement idempotency key differs"))
                };
            }
        }
        Ok(None)
    }
    async fn accept_measurement_plan(
        &self,
        scope: &TenantScope,
        key: &str,
        request_hash: &str,
        plan: StandaloneMeasurementPlan,
        origin: Option<RunId>,
    ) -> Result<StandaloneMeasurementPlan, AppError> {
        plan.validate(scope)?;
        if key.trim().is_empty() || request_hash.is_empty() {
            return Err(AppError::invalid_request(
                "measurement idempotency identity required",
            ));
        }
        let (o, t, p) = scope_key(scope)?;
        let mut all = self.0.lock().await;
        for ((eo, et, ep, _), entry) in all.iter() {
            if (*eo, *et, *ep) == (o, t, p)
                && let Some((existing_key, hash)) = &entry.measurement_request
                && existing_key == key
            {
                return if hash == request_hash {
                    Ok(entry
                        .measurement
                        .as_ref()
                        .expect("measurement owner")
                        .clone())
                } else {
                    Err(AppError::conflict("measurement idempotency key differs"))
                };
            }
        }
        if all.contains_key(&(o, t, p, ChannelOwner::Measurement(plan.plan_id)))
            || all.values().any(|entry| {
                plan.targets
                    .iter()
                    .any(|target| entry.target(target.target_id).is_some())
            })
        {
            return Err(AppError::conflict(
                "measurement plan or target already exists",
            ));
        }
        all.insert(
            (o, t, p, ChannelOwner::Measurement(plan.plan_id)),
            MemoryCycle {
                measurement: Some(plan.clone()),
                measurement_request: Some((key.to_owned(), request_hash.to_owned())),
                measurement_origin: origin,
                ..Default::default()
            },
        );
        Ok(plan)
    }

    async fn measurement_receipts(
        &self,
        scope: &TenantScope,
        runs: &[RunId],
    ) -> Result<Vec<MeasurementRunReceipt>, AppError> {
        let owner = scope_key(scope)?;
        let all = self.0.lock().await;
        let mut accepted = Vec::new();
        for (&(o, t, p, _), entry) in all.iter() {
            if (o, t, p) == owner
                && let Some(run_id) = entry.measurement_origin
                && runs.contains(&run_id)
                && let Some(plan) = &entry.measurement
            {
                accepted.push((run_id, plan));
            }
        }
        accepted.sort_by_key(|(_, plan)| (plan.created_at, plan.plan_id));
        Ok(accepted
            .into_iter()
            .flat_map(|(run_id, plan)| {
                plan.targets
                    .iter()
                    .map(move |target| MeasurementRunReceipt {
                        run_id,
                        plan_id: plan.plan_id,
                        target_id: target.target_id,
                    })
            })
            .collect())
    }

    async fn get_measurement_plan(
        &self,
        scope: &TenantScope,
        plan_id: Uuid,
    ) -> Result<Option<StandaloneMeasurementPlan>, AppError> {
        let (o, t, p) = scope_key(scope)?;
        Ok(self
            .0
            .lock()
            .await
            .get(&(o, t, p, ChannelOwner::Measurement(plan_id)))
            .and_then(|entry| entry.measurement.clone()))
    }

    async fn list_measurement_plans(
        &self,
        scope: &TenantScope,
        after_plan_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<StandaloneMeasurementPlan>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request("invalid measurement page size"));
        }
        let key = scope_key(scope)?;
        let all = self.0.lock().await;
        let cursor = after_plan_id
            .map(|id| {
                all.get(&(key.0, key.1, key.2, ChannelOwner::Measurement(id)))
                    .and_then(|entry| entry.measurement.as_ref())
                    .map(|plan| (plan.created_at, plan.plan_id))
                    .ok_or_else(|| AppError::invalid_request("invalid measurement cursor"))
            })
            .transpose()?;
        let mut plans: Vec<_> = all
            .iter()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .filter_map(|(_, entry)| entry.measurement.as_ref())
            .filter(|plan| cursor.is_none_or(|after| (plan.created_at, plan.plan_id) < after))
            .cloned()
            .collect();
        plans.sort_unstable_by_key(|plan| std::cmp::Reverse((plan.created_at, plan.plan_id)));
        plans.truncate(limit);
        Ok(plans)
    }
    async fn list_optimization_measurement_plans(
        &self,
        scope: &TenantScope,
        after_plan_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<StandaloneMeasurementPlan>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request("invalid measurement page size"));
        }
        let key = scope_key(scope)?;
        let all = self.0.lock().await;
        let eligible = |plan: &StandaloneMeasurementPlan| {
            plan.targets.iter().any(|target| {
                matches!(
                    &target.input,
                    ChannelTargetInput::Measure {
                        question_binding: Some(FrozenQuestionBinding {
                            purpose: QuestionPurpose::Optimization,
                            ..
                        }),
                        ..
                    }
                )
            })
        };
        let cursor = after_plan_id
            .map(|id| {
                all.get(&(key.0, key.1, key.2, ChannelOwner::Measurement(id)))
                    .and_then(|entry| entry.measurement.as_ref())
                    .filter(|plan| eligible(plan))
                    .map(|plan| (plan.created_at, plan.plan_id))
                    .ok_or_else(|| AppError::invalid_request("invalid measurement cursor"))
            })
            .transpose()?;
        let mut plans: Vec<_> = all
            .iter()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .filter_map(|(_, entry)| entry.measurement.as_ref())
            .filter(|plan| eligible(plan))
            .filter(|plan| cursor.is_none_or(|after| (plan.created_at, plan.plan_id) < after))
            .cloned()
            .collect();
        plans.sort_unstable_by_key(|plan| std::cmp::Reverse((plan.created_at, plan.plan_id)));
        plans.truncate(limit);
        Ok(plans)
    }
    async fn materialize_pending_commands(
        &self,
        _after_command_id: Option<Uuid>,
        limit: usize,
    ) -> Result<Vec<ChannelDispatchCandidate>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request("invalid command page size"));
        }
        // Independent memory stores cannot implement a cross-repository transaction.
        Ok(vec![])
    }

    async fn insert_generated_target(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
        command_id: Uuid,
        target: ChannelTarget,
    ) -> Result<ChannelTarget, AppError> {
        if target.target_id != command_id
            || !matches!(target.input, ChannelTargetInput::GeneratedPublish { .. })
        {
            return Err(AppError::invalid_request(
                "invalid generated command target",
            ));
        }
        let (o, t, p) = scope_key(scope)?;
        let mut all = self.0.lock().await;
        if let Some(existing) = all.iter().find_map(|(&(eo, et, ep, _), cycle)| {
            (eo == o && et == t && ep == p)
                .then(|| cycle.target(command_id))
                .flatten()
        }) {
            return if existing == &target {
                Ok(existing.clone())
            } else {
                Err(AppError::conflict("generated command target differs"))
            };
        }
        all.entry((o, t, p, ChannelOwner::Cycle(cycle_id)))
            .or_default()
            .generated
            .insert(command_id, target.clone());
        Ok(target)
    }
    async fn reserve_account(
        &self,
        scope: &TenantScope,
        account_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
        expires_at: DateTime<Utc>,
    ) -> Result<(), AppError> {
        scope_key(scope)?;
        if expires_at <= at || expires_at - at > CHANNEL_EXECUTION_LEASE {
            return Err(AppError::invalid_request(
                "invalid account reservation duration",
            ));
        }
        let mut reservations = self.1.lock().await;
        let key = (scope.operator_id.as_uuid(), account_id);
        if self.2.lock().await.values().any(|op| {
            op.scope.operator_id == scope.operator_id
                && op.owns_account(account_id)
                && op.state != crate::BrowserOperationState::Disposed
        }) {
            return Err(AppError::conflict("channel account browser busy"));
        }
        if reservations
            .get(&key)
            .is_some_and(|(_, expiry)| *expiry > at)
        {
            return Err(AppError::conflict("channel account preflight busy"));
        }
        reservations.insert(key, (reservation_id, expires_at));
        Ok(())
    }

    async fn release_account(
        &self,
        scope: &TenantScope,
        account_id: Uuid,
        reservation_id: Uuid,
    ) -> Result<(), AppError> {
        scope_key(scope)?;
        let mut reservations = self.1.lock().await;
        let key = (scope.operator_id.as_uuid(), account_id);
        if self.2.lock().await.values().any(|op| {
            op.scope.operator_id == scope.operator_id
                && op.owns_account(account_id)
                && op.state != crate::BrowserOperationState::Disposed
        }) {
            return Ok(());
        }
        if reservations
            .get(&key)
            .is_some_and(|(owner, _)| *owner == reservation_id)
        {
            reservations.remove(&key);
        }
        Ok(())
    }

    async fn claim_reserved(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        reservation_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<(ChannelTarget, ChannelAttempt), AppError> {
        let mut reservations = self.1.lock().await;
        let target = self.get_target(scope, target_id).await?.target;
        if !reservations
            .get(&(scope.operator_id.as_uuid(), target.input.account_id()))
            .is_some_and(|(owner, expiry)| *owner == reservation_id && *expiry > at)
        {
            return Err(AppError::conflict("account preflight reservation expired"));
        }
        let claimed = self.claim(scope, target_id, attempt_id, at).await?;
        // Preflight may have consumed most of the original reservation. Renew
        // only its current owner, atomically with a successful one-shot claim.
        reservations.insert(
            (scope.operator_id.as_uuid(), target.input.account_id()),
            (
                reservation_id,
                at + if matches!(target.input, ChannelTargetInput::Measure { .. }) {
                    CHANNEL_MEASUREMENT_LEASE
                } else {
                    CHANNEL_EXECUTION_LEASE
                },
            ),
        );
        Ok(claimed)
    }
    async fn scan_pending(
        &self,
        after_target_id: Option<Uuid>,
        as_of: DateTime<Utc>,
        limit: usize,
    ) -> Result<Vec<ChannelDispatchCandidate>, AppError> {
        if limit == 0 || limit > 1000 {
            return Err(AppError::invalid_request(
                "invalid channel dispatch page size",
            ));
        }
        let all = self.0.lock().await;
        let mut candidates = all
            .iter()
            .flat_map(|(&(operator, tenant, project, _), cycle)| {
                cycle.targets().filter_map(move |target| {
                        if after_target_id.is_some_and(|after| target.target_id <= after)
                            || cycle.attempts.contains_key(&target.target_id)
                            || matches!(&target.input, ChannelTargetInput::Measure { scheduled_at, .. } if *scheduled_at > as_of)
                        {
                            return None;
                        }
                        Some(ChannelDispatchCandidate {
                            scope: TenantScope::new(
                                crate::OperatorId::new(operator),
                                crate::TenantId::new(tenant),
                                Some(ProjectId::new(project)),
                            ),
                            target_id: target.target_id,
                        })
                    })
            })
            .collect::<Vec<_>>();
        candidates.sort_unstable_by_key(|candidate| candidate.target_id);
        candidates.truncate(limit);
        Ok(candidates)
    }
    async fn create_plan(
        &self,
        scope: &TenantScope,
        plan: ChannelPlan,
    ) -> Result<ChannelPlan, AppError> {
        if scope.project_id != Some(plan.project_id) {
            return Err(AppError::forbidden("plan outside project"));
        }
        if plan
            .targets
            .iter()
            .any(|target| matches!(target.input, ChannelTargetInput::GeneratedPublish { .. }))
        {
            return Err(AppError::invalid_request(
                "generated publication cannot be frozen into a legacy plan",
            ));
        }
        let mut all = self.0.lock().await;
        let cycle = all
            .entry((
                scope_key(scope)?.0,
                scope_key(scope)?.1,
                scope_key(scope)?.2,
                ChannelOwner::Cycle(plan.cycle_id),
            ))
            .or_default();
        if let Some(existing) = &cycle.plan {
            if existing.input_hash == plan.input_hash {
                return Ok(existing.clone());
            }
            return Err(AppError::conflict("channel plan already frozen"));
        }
        cycle.plan = Some(plan.clone());
        Ok(plan)
    }

    async fn get_plan(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
    ) -> Result<Option<ChannelPlan>, AppError> {
        let (o, t, p) = scope_key(scope)?;
        Ok(self
            .0
            .lock()
            .await
            .get(&(o, t, p, ChannelOwner::Cycle(cycle_id)))
            .and_then(|cycle| cycle.plan.clone()))
    }

    async fn claim(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        at: DateTime<Utc>,
    ) -> Result<(ChannelTarget, ChannelAttempt), AppError> {
        let mut all = self.0.lock().await;
        let key = scope_key(scope)?;
        let pending_target = all
            .iter()
            .filter(|((o, t, p, _), _)| (*o, *t, *p) == key)
            .flat_map(|(_, cycle)| cycle.targets())
            .find(|target| target.target_id == target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("target not found"))?;
        if pending_target.input.is_publication()
            && all
                .iter()
                // A pool account can serve several tenants/projects under one
                // operator; its write lease is account-wide, not project-wide.
                .filter(|((o, _, _, _), _)| *o == key.0)
                .any(|(_, cycle)| {
                    cycle.targets().any(|target| {
                        target.input.is_publication()
                            && target.input.account_id() == pending_target.input.account_id()
                            && cycle
                                .attempts
                                .get(&target.target_id)
                                .is_some_and(|attempts| {
                                    attempts.iter().any(|attempt| attempt.received_at.is_none())
                                })
                    })
                })
        {
            return Err(AppError::conflict(
                "channel account already has a publication in flight",
            ));
        }
        let cycle = all
            .iter_mut()
            .find(|((o, t, p, _), cycle)| (*o, *t, *p) == key && cycle.target(target_id).is_some())
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("target not found"))?;
        let target = cycle
            .target(target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("target not found"))?;
        if cycle
            .attempts
            .get(&target_id)
            .is_some_and(|attempts| !attempts.is_empty())
        {
            return Err(AppError::conflict(
                "target already attempted; inspect or reconcile existing outcome",
            ));
        }
        let attempt = ChannelAttempt {
            attempt_id,
            target_id,
            claimed_at: at,
            outcome: None,
            received_at: None,
        };
        // Request policy is immutable. Hold the same ledger lock until both
        // the original attempt and its cleanup authority exist.
        let withdrawal = if let ChannelTargetInput::GeneratedPublish {
            origin_request_id: Some(id),
            ..
        } = &target.input
        {
            match &self.5 {
                Some(requests) => {
                    let request = requests.get(scope, *id).await?;
                    if request.withdraw_after_publish
                        && !matches!(&target.input,
                        ChannelTargetInput::GeneratedPublish { platform, placement_slot, account_id, rich_payload: None, .. }
                        if platform == "zhihu" && placement_slot == "short_post" && *account_id == request.account_id
                            && request.platform_id == *platform && request.placement_slot == *placement_slot
                            && request.account_owner_kind == "customer" && request.format == crate::TEXT_DISTRIBUTION_FORMAT)
                    {
                        return Err(AppError::conflict(
                            "withdrawal publication authority differs",
                        ));
                    }
                    request
                        .withdraw_after_publish
                        .then(|| PublicationWithdrawal {
                            scope: scope.clone(),
                            request_id: *id,
                            target_id,
                            attempt_id,
                            account_id: target.input.account_id(),
                            state: PublicationWithdrawalState::AwaitingPublication,
                            external_id: None,
                            public_url: None,
                            execution_id: None,
                            claimed_at: None,
                            evidence: serde_json::json!({}),
                            finished_at: None,
                            error_code: None,
                        })
                }
                None => None,
            }
        } else {
            None
        };
        cycle
            .attempts
            .entry(target_id)
            .or_default()
            .push(attempt.clone());
        if let Some(row) = withdrawal {
            cycle.withdrawals.insert(attempt_id, row);
        }
        Ok((target, attempt))
    }

    async fn finish(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        outcome: ChannelOutcome,
        received_at: DateTime<Utc>,
    ) -> Result<ChannelTargetView, AppError> {
        let mut all = self.0.lock().await;
        let key = scope_key(scope)?;
        let cycle = all
            .iter_mut()
            .find(|((o, t, p, _), cycle)| (*o, *t, *p) == key && cycle.target(target_id).is_some())
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("target not found"))?;
        let target = cycle
            .target(target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("target not found"))?;
        let mut outcome = outcome;
        if matches!(
            &target.input,
            ChannelTargetInput::GeneratedPublish {
                rich_payload: Some(_),
                ..
            }
        ) {
            let authorized = cycle
                .publication_send
                .get(&attempt_id)
                .is_some_and(|registration| registration.send_authorized_at.is_some());
            if outcome.status == ChannelOutcomeStatus::Verified
                || (outcome.status == ChannelOutcomeStatus::Published && !authorized)
            {
                // Text-only readback never proves rich media. A published
                // result cannot predate the one-shot send authorization.
                outcome.status = ChannelOutcomeStatus::Unknown;
            }
        }
        let attempts = cycle
            .attempts
            .get_mut(&target_id)
            .ok_or_else(|| AppError::not_found("attempt not found"))?;
        let attempt = attempts
            .iter_mut()
            .find(|attempt| attempt.attempt_id == attempt_id)
            .ok_or_else(|| AppError::not_found("attempt not found"))?;
        if let Some(previous) = &attempt.outcome {
            if previous != &outcome {
                return Err(AppError::conflict("attempt outcome already recorded"));
            }
        } else {
            attempt.outcome = Some(outcome);
            attempt.received_at = Some(received_at);
        }
        Ok(ChannelTargetView {
            target,
            attempts: attempts.clone(),
        })
    }

    async fn store_publication_binding(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
        binding: ChannelSecret,
    ) -> Result<(), AppError> {
        if binding.encrypted_bytes().is_empty() {
            return Err(AppError::invalid_request(
                "empty encrypted publication binding",
            ));
        }
        let mut all = self.0.lock().await;
        let key = scope_key(scope)?;
        let cycle = all
            .iter_mut()
            .find(|((o, t, p, _), cycle)| (*o, *t, *p) == key && cycle.target(target_id).is_some())
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("target not found"))?;
        if !cycle
            .target(target_id)
            .is_some_and(|target| target.input.is_publication())
        {
            return Err(AppError::invalid_request(
                "binding requires a publication target",
            ));
        }
        let attempt = cycle
            .attempts
            .get(&target_id)
            .and_then(|attempts| {
                attempts
                    .iter()
                    .find(|attempt| attempt.attempt_id == attempt_id)
            })
            .ok_or_else(|| AppError::not_found("attempt not found"))?;
        if let Some(existing) = cycle.publication_bindings.get(&attempt_id) {
            return if existing.encrypted_bytes() == binding.encrypted_bytes() {
                Ok(())
            } else {
                Err(AppError::conflict("publication binding already recorded"))
            };
        }
        if attempt.received_at.is_some() {
            return Err(AppError::conflict("publication attempt already finished"));
        }
        cycle.publication_bindings.insert(attempt_id, binding);
        Ok(())
    }

    async fn get_publication_binding(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
        attempt_id: Uuid,
    ) -> Result<Option<ChannelSecret>, AppError> {
        let all = self.0.lock().await;
        let key = scope_key(scope)?;
        let cycle = all
            .iter()
            .find(|((o, t, p, _), cycle)| (*o, *t, *p) == key && cycle.target(target_id).is_some())
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("target not found"))?;
        if !cycle
            .target(target_id)
            .is_some_and(|target| target.input.is_publication())
        {
            return Err(AppError::invalid_request(
                "binding requires a publication target",
            ));
        }
        if !cycle.attempts.get(&target_id).is_some_and(|attempts| {
            attempts
                .iter()
                .any(|attempt| attempt.attempt_id == attempt_id)
        }) {
            return Err(AppError::not_found("attempt not found"));
        }
        Ok(cycle.publication_bindings.get(&attempt_id).cloned())
    }

    async fn get_target(
        &self,
        scope: &TenantScope,
        target_id: Uuid,
    ) -> Result<ChannelTargetView, AppError> {
        let all = self.0.lock().await;
        let key = scope_key(scope)?;
        let cycle = all
            .iter()
            .find(|((o, t, p, _), cycle)| (*o, *t, *p) == key && cycle.target(target_id).is_some())
            .map(|(_, cycle)| cycle)
            .ok_or_else(|| AppError::not_found("target not found"))?;
        let target = cycle
            .target(target_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("target not found"))?;
        Ok(ChannelTargetView {
            target,
            attempts: cycle.attempts.get(&target_id).cloned().unwrap_or_default(),
        })
    }

    async fn cycle_inputs(
        &self,
        scope: &TenantScope,
        cycle_id: Uuid,
        as_of: DateTime<Utc>,
    ) -> Result<ChannelCycleInputs, AppError> {
        let all = self.0.lock().await;
        let (o, t, p) = scope_key(scope)?;
        let cycle = all.get(&(o, t, p, ChannelOwner::Cycle(cycle_id)));
        Ok(match cycle.and_then(|cycle| cycle.plan.as_ref()) {
            Some(plan) if plan.created_at <= as_of => {
                frozen_cycle_inputs(plan, &cycle.expect("matched cycle").attempts, as_of)
            }
            _ => ChannelCycleInputs {
                manifests: vec![],
                publications: None,
                measurements: None,
            },
        })
    }
}

#[cfg(test)]
mod withdrawal_tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> (PublicationWithdrawal, ChannelTarget, ChannelAttempt) {
        let now = Utc::now();
        let request_id = Uuid::new_v4();
        let account_id = Uuid::new_v4();
        let target_id = Uuid::new_v4();
        let attempt_id = Uuid::new_v4();
        let row = PublicationWithdrawal {
            scope: TenantScope::new(
                Uuid::new_v4().into(),
                Uuid::new_v4().into(),
                Some(Uuid::new_v4().into()),
            ),
            request_id,
            target_id,
            attempt_id,
            account_id,
            state: PublicationWithdrawalState::AwaitingPublication,
            external_id: None,
            public_url: None,
            execution_id: None,
            claimed_at: None,
            evidence: json!({}),
            finished_at: None,
            error_code: None,
        };
        let target = ChannelTarget {
            target_id,
            input: ChannelTargetInput::GeneratedPublish {
                content_revision_id: Uuid::new_v4(),
                variant_id: Uuid::new_v4(),
                publication_intent_id: Uuid::new_v4(),
                distribution_target_id: Uuid::nil(),
                origin_request_id: Some(request_id),
                platform: "zhihu".into(),
                placement_slot: "short_post".into(),
                account_id,
                title: "Synthetic thought".into(),
                body: "Synthetic body".into(),
                body_sha256: sha256_hex(b"Synthetic body"),
                payload_hash: "synthetic".into(),
                evidence: vec![],
                rich_payload: None,
            },
        };
        let attempt = ChannelAttempt {
            attempt_id,
            target_id,
            claimed_at: now,
            received_at: Some(now),
            outcome: Some(ChannelOutcome {
                status: ChannelOutcomeStatus::Unknown,
                detail: None,
                occurred_at: now,
                raw_answer: None,
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: Some("synthetic.v1".into()),
                fixture: false,
                runner_evidence: vec![
                    json!({"kind":"publication_created","schema_version":"geo.publication.created.v1",
                    "url":"https://www.zhihu.com/pin/42","external_id":"42","request_method":"POST",
                    "request_url":"https://www.zhihu.com/api/v4/content/publish","http_status":201,
                    "expected_sha256":crate::plain_text_publication_readback_hash("short_post", "", "Synthetic body"),
                    "attempt_id":attempt_id,"target_id":target_id,"account_id":account_id,
                    "connector_version":"synthetic.v1","observed_at":now}),
                ],
            }),
        };
        (row, target, attempt)
    }

    #[test]
    fn withdrawal_requires_original_causal_candidate_and_keeps_original_outcome() {
        let (row, target, attempt) = fixture();
        let mut resolved = row.clone();
        resolve_publication_withdrawal(&mut resolved, &target, &attempt).unwrap();
        assert_eq!(resolved.state, PublicationWithdrawalState::Ready);
        assert_eq!(resolved.external_id.as_deref(), Some("42"));
        for field in [
            "external_id",
            "request_method",
            "request_url",
            "http_status",
            "expected_sha256",
            "attempt_id",
            "target_id",
            "account_id",
            "url",
            "connector_version",
        ] {
            let mut wrong = attempt.clone();
            wrong.outcome.as_mut().unwrap().runner_evidence[0][field] = json!("unrelated");
            let mut rejected = row.clone();
            resolve_publication_withdrawal(&mut rejected, &target, &wrong).unwrap();
            assert_eq!(
                rejected.state,
                PublicationWithdrawalState::AwaitingPublication,
                "{field}"
            );
        }
        let mut navigation_only = attempt.clone();
        navigation_only.outcome.as_mut().unwrap().runner_evidence = vec![json!({
            "kind":"publication_candidate","schema_version":"geo.publication.candidate.v1",
            "url":"https://www.zhihu.com/pin/42","source":"post_submit_navigation",
            "expected_sha256":crate::plain_text_publication_readback_hash("short_post","","Synthetic body"),
            "attempt_id":attempt.attempt_id,"target_id":target.target_id,"account_id":row.account_id,
            "connector_version":"synthetic.v1","observed_at":attempt.claimed_at})];
        let mut rejected = row.clone();
        resolve_publication_withdrawal(&mut rejected, &target, &navigation_only).unwrap();
        assert_eq!(
            rejected.state,
            PublicationWithdrawalState::AwaitingPublication
        );
        assert_eq!(
            attempt.outcome.as_ref().unwrap().status,
            ChannelOutcomeStatus::Unknown
        );
    }

    #[tokio::test]
    async fn withdrawal_claim_is_scoped_once_only_and_unknown_cannot_retry() {
        let (mut row, target, attempt) = fixture();
        resolve_publication_withdrawal(&mut row, &target, &attempt).unwrap();
        let repository = MemoryChannelJobRepository::default();
        let (o, t, p) = scope_key(&row.scope).unwrap();
        repository
            .0
            .lock()
            .await
            .entry((o, t, p, ChannelOwner::Cycle(Uuid::new_v4())))
            .or_default()
            .withdrawals
            .insert(row.attempt_id, row.clone());
        let mut other = row.scope.clone();
        other.project_id = Some(Uuid::new_v4().into());
        assert!(
            repository
                .get_withdrawal(&other, row.attempt_id)
                .await
                .is_err()
        );
        let now = Utc::now();
        let reservation = Uuid::new_v4();
        repository
            .reserve_account(
                &row.scope,
                row.account_id,
                reservation,
                now,
                now + CHANNEL_EXECUTION_LEASE,
            )
            .await
            .unwrap();
        let execution = Uuid::new_v4();
        let (first, second) = tokio::join!(
            repository.claim_withdrawal(&row.scope, row.attempt_id, execution, reservation, now),
            repository.claim_withdrawal(
                &row.scope,
                row.attempt_id,
                Uuid::new_v4(),
                reservation,
                now
            )
        );
        assert_ne!(first.is_ok(), second.is_ok());
        let claimed = first.or(second).unwrap();
        let finished = repository
            .finish_withdrawal(
                &row.scope,
                row.attempt_id,
                claimed.execution_id.unwrap(),
                json!({}),
                Utc::now(),
            )
            .await
            .unwrap();
        assert_eq!(finished.state, PublicationWithdrawalState::Unknown);
        assert!(
            repository
                .claim_withdrawal(&row.scope, row.attempt_id, Uuid::new_v4(), reservation, now)
                .await
                .is_err()
        );
        assert!(
            repository
                .scan_withdrawals(None, 10)
                .await
                .unwrap()
                .is_empty()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{OperatorId, QuestionReference, TenantId};

    #[tokio::test]
    async fn measurement_pages_sort_by_time_then_uuid_and_validate_scoped_eligible_cursors() {
        let repo = MemoryChannelJobRepository::default();
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let other = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let now = Utc::now();
        let base = Uuid::new_v4().as_u128() & !0xff;
        let version = Uuid::new_v4();
        let mut ids = Vec::new();
        // Creation times deliberately contradict UUID order; the two newest
        // plans share a timestamp, testing the stable tie-break across pages.
        for (offset, seconds_ago, purpose) in [
            (9, 60, Some(QuestionPurpose::Optimization)),
            (2, 0, Some(QuestionPurpose::Optimization)),
            (1, 0, Some(QuestionPurpose::Optimization)),
            (8, 30, Some(QuestionPurpose::FrozenEvaluation)),
            (7, 40, None),
            (3, 50, Some(QuestionPurpose::Optimization)),
        ] {
            let plan_id = Uuid::from_u128(base + offset);
            ids.push(plan_id);
            let plan = StandaloneMeasurementPlan {
                plan_id,
                project_id: scope.project_id.unwrap(),
                title: "Topic".into(),
                input_hash: plan_id.to_string(),
                revision: 1,
                created_at: now - chrono::Duration::seconds(seconds_ago),
                targets: vec![ChannelTarget {
                    target_id: Uuid::new_v4(),
                    input: ChannelTargetInput::Measure {
                        account_id: Uuid::new_v4(),
                        provider: "fixture".into(),
                        model: "fixed".into(),
                        surface: "consumer_web".into(),
                        search_mode: "web_search".into(),
                        protocol_version: "v1".into(),
                        question_set_version: "ad-hoc".into(),
                        question: "Topic question".into(),
                        market: "global".into(),
                        language: "en".into(),
                        scheduled_at: now,
                        sample_ordinal: 0,
                        question_binding: purpose.map(|purpose| FrozenQuestionBinding {
                            reference: QuestionReference {
                                question_set_id: Uuid::new_v4(),
                                question_set_version_id: version,
                                question_id: Uuid::new_v4(),
                                question_revision_id: Uuid::new_v4(),
                            },
                            purpose,
                            split_policy_version: "synthetic_v1".into(),
                        }),
                    },
                }],
            };
            repo.create_measurement_plan(&scope, &plan_id.to_string(), "request", plan)
                .await
                .unwrap();
        }
        let expected_all = [ids[1], ids[2], ids[3], ids[4], ids[5], ids[0]];
        let expected_optimization = [ids[1], ids[2], ids[5], ids[0]];
        for (optimization, expected) in [
            (false, expected_all.as_slice()),
            (true, expected_optimization.as_slice()),
        ] {
            let mut cursor = None;
            let mut observed = Vec::new();
            loop {
                let page = if optimization {
                    repo.list_optimization_measurement_plans(&scope, cursor, 1)
                        .await
                        .unwrap()
                } else {
                    repo.list_measurement_plans(&scope, cursor, 1)
                        .await
                        .unwrap()
                };
                if page.is_empty() {
                    break;
                }
                cursor = Some(page[0].plan_id);
                observed.push(page[0].plan_id);
            }
            assert_eq!(observed, expected);
            assert_eq!(
                (if optimization {
                    repo.list_optimization_measurement_plans(&scope, Some(Uuid::new_v4()), 1)
                        .await
                } else {
                    repo.list_measurement_plans(&scope, Some(Uuid::new_v4()), 1)
                        .await
                })
                .unwrap_err()
                .code,
                crate::ErrorCode::InvalidRequest
            );
        }
        assert_eq!(
            repo.list_measurement_plans(&other, Some(ids[1]), 1)
                .await
                .unwrap_err()
                .code,
            crate::ErrorCode::InvalidRequest
        );
        assert_eq!(
            repo.list_optimization_measurement_plans(&scope, Some(ids[3]), 1)
                .await
                .unwrap_err()
                .code,
            crate::ErrorCode::InvalidRequest
        );
        assert_eq!(
            repo.list_optimization_measurement_plans(&scope, Some(ids[4]), 1)
                .await
                .unwrap_err()
                .code,
            crate::ErrorCode::InvalidRequest
        );
    }

    #[tokio::test]
    async fn standalone_measurements_replay_scope_dispatch_and_never_enter_cycle_reports() {
        let repo = MemoryChannelJobRepository::default();
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let now = Utc::now();
        let plan = StandaloneMeasurementPlan {
            plan_id: Uuid::new_v4(),
            project_id: scope.project_id.unwrap(),
            title: "General topic".into(),
            input_hash: "frozen".into(),
            revision: 1,
            created_at: now,
            targets: vec![ChannelTarget {
                target_id: Uuid::new_v4(),
                input: ChannelTargetInput::Measure {
                    account_id: Uuid::new_v4(),
                    provider: "fixture".into(),
                    model: "fixed".into(),
                    surface: "consumer_web".into(),
                    search_mode: "web_search".into(),
                    protocol_version: "v1".into(),
                    question_set_version: "ad-hoc".into(),
                    question: "How are eclipses predicted?".into(),
                    market: "global".into(),
                    language: "en".into(),
                    scheduled_at: now,
                    sample_ordinal: 0,
                    question_binding: None,
                },
            }],
        };
        assert_eq!(
            repo.create_measurement_plan(&scope, "key", "request", plan.clone())
                .await
                .unwrap(),
            plan
        );
        let mut retry = plan.clone();
        retry.plan_id = Uuid::new_v4();
        assert_eq!(
            repo.create_measurement_plan(&scope, "key", "request", retry.clone())
                .await
                .unwrap(),
            plan
        );
        assert_eq!(
            repo.create_measurement_plan(&scope, "key", "different", retry)
                .await
                .unwrap_err()
                .code,
            crate::ErrorCode::Conflict
        );
        assert_eq!(
            repo.replay_measurement_plan(&scope, "key", "request")
                .await
                .unwrap(),
            Some(plan.clone())
        );
        let other = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(ProjectId::new(Uuid::new_v4())),
        );
        assert!(
            repo.get_measurement_plan(&other, plan.plan_id)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            repo.replay_measurement_plan(&other, "key", "request")
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            repo.list_measurement_plans(&scope, None, 1).await.unwrap(),
            vec![plan.clone()]
        );
        assert!(
            repo.list_measurement_plans(&scope, Some(plan.plan_id), 1)
                .await
                .unwrap()
                .is_empty()
        );
        // An owner UUID collision cannot make standalone measurements appear in a cycle.
        assert!(
            repo.cycle_inputs(&scope, plan.plan_id, now)
                .await
                .unwrap()
                .measurements
                .is_none()
        );
        assert_eq!(repo.scan_pending(None, now, 10).await.unwrap().len(), 1);
        let reservation = Uuid::new_v4();
        repo.reserve_account(
            &scope,
            plan.targets[0].input.account_id(),
            reservation,
            now,
            now + chrono::Duration::seconds(30),
        )
        .await
        .unwrap();
        let attempt = Uuid::new_v4();
        repo.claim_reserved(&scope, plan.targets[0].target_id, attempt, reservation, now)
            .await
            .unwrap();
        assert!(repo.scan_pending(None, now, 10).await.unwrap().is_empty());
        assert_eq!(
            repo.clone()
                .get_target(&scope, plan.targets[0].target_id)
                .await
                .unwrap()
                .attempts[0]
                .attempt_id,
            attempt
        );
        let mut invalid = plan;
        invalid.targets.clear();
        assert!(
            repo.create_measurement_plan(&scope, "invalid", "request", invalid)
                .await
                .is_err()
        );
    }

    #[test]
    fn legacy_measure_serialization_is_byte_stable_and_does_not_acquire_purpose() {
        let old = r#"{"kind":"measure","account_id":"00000000-0000-0000-0000-000000000001","provider":"kimi","model":"fixed","surface":"consumer_web","search_mode":"web_search","protocol_version":"v1","question_set_version":"free-text-version","question":"Question?","market":"CN","language":"en","scheduled_at":"2026-09-25T00:00:00Z","sample_ordinal":0}"#;
        let input: ChannelTargetInput = serde_json::from_str(old).unwrap();
        assert_eq!(serde_json::to_string(&input).unwrap(), old);
        assert_eq!(
            input.comparison_key().as_deref(),
            Some("kimi|fixed|consumer_web|web_search|v1|free-text-version|CN|en")
        );
        let mut changed = input.clone();
        if let ChannelTargetInput::Measure {
            question_binding, ..
        } = &mut changed
        {
            *question_binding = Some(FrozenQuestionBinding {
                reference: QuestionReference {
                    question_set_id: Uuid::new_v4(),
                    question_set_version_id: Uuid::new_v4(),
                    question_id: Uuid::new_v4(),
                    question_revision_id: Uuid::new_v4(),
                },
                purpose: QuestionPurpose::Optimization,
                split_policy_version: "project_registry_nfkc_v1".into(),
            });
        }
        assert_ne!(
            serde_json::to_vec(&input).unwrap(),
            serde_json::to_vec(&changed).unwrap()
        );
    }

    #[test]
    fn optimizer_projection_excludes_heldout_unclassified_fixture_and_nested_canary() {
        let now = Utc::now();
        let cycle = Uuid::new_v4();
        let version = Uuid::new_v4();
        let make = |purpose: Option<QuestionPurpose>, question: &str| {
            let target_id = Uuid::new_v4();
            let binding = purpose.map(|purpose| FrozenQuestionBinding {
                reference: QuestionReference {
                    question_set_id: Uuid::new_v4(),
                    question_set_version_id: version,
                    question_id: Uuid::new_v4(),
                    question_revision_id: Uuid::new_v4(),
                },
                purpose,
                split_policy_version: "project_registry_nfkc_v1".into(),
            });
            ChannelTarget {
                target_id,
                input: ChannelTargetInput::Measure {
                    account_id: Uuid::new_v4(),
                    provider: "kimi".into(),
                    model: "fixed".into(),
                    surface: "consumer_web".into(),
                    search_mode: "web_search".into(),
                    protocol_version: "v1".into(),
                    question_set_version: if binding.is_some() {
                        version.to_string()
                    } else {
                        "legacy".into()
                    },
                    question: question.into(),
                    market: "global".into(),
                    language: "en".into(),
                    scheduled_at: now,
                    sample_ordinal: 0,
                    question_binding: binding,
                },
            }
        };
        let targets = vec![
            make(Some(QuestionPurpose::Optimization), "eligible"),
            make(
                Some(QuestionPurpose::FrozenEvaluation),
                "HELDOUT_QUESTION_CANARY",
            ),
            make(None, "UNCLASSIFIED_QUESTION_CANARY"),
            make(
                Some(QuestionPurpose::Optimization),
                "FIXTURE_QUESTION_CANARY",
            ),
            make(
                Some(QuestionPurpose::Optimization),
                "INVALID_EVIDENCE_CANARY",
            ),
        ];
        let plan = ChannelPlan {
            plan_id: Uuid::new_v4(),
            project_id: ProjectId::new(Uuid::new_v4()),
            cycle_id: cycle,
            input_hash: "test".into(),
            revision: 1,
            created_at: now,
            targets: targets.clone(),
        };
        let mut attempts = HashMap::new();
        for (index, target) in targets.iter().enumerate() {
            let ChannelTargetInput::Measure {
                account_id,
                provider,
                model,
                surface,
                search_mode,
                protocol_version,
                question_set_version,
                question,
                market,
                language,
                scheduled_at,
                sample_ordinal,
                ..
            } = &target.input
            else {
                unreachable!()
            };
            let mut proof = serde_json::json!({
                "kind":"official_search_observation",
                "schema_version":"geo.measure.official_search.v4",
                "target_id":target.target_id,
                "account_id":account_id,
                "provider":provider,
                "model":model,
                "surface":surface,
                "search_mode":search_mode,
                "protocol_version":protocol_version,
                "question_set_version":question_set_version,
                "question_sha256":sha256_hex(question.as_bytes()),
                "market":market,
                "language":language,
                "scheduled_at":scheduled_at,
                "sample_ordinal":sample_ordinal,
                "connector_version":"official_search_verified.v1",
                "provenance":"live",
                "disposition":"observed",
                "raw_answer": if index == 1 { "HELDOUT_ANSWER_CANARY" } else { "observed answer" },
                "search_event":{
                    "kind":"official_search_event","provenance":"live",
                    "source":"browser_response_ai","observed_at":now,
                    "search_used":"yes","request_model":model,
                    "request_question_sha256":sha256_hex(question.as_bytes()),
                    "extraction_model":"synthetic-extractor",
                    "extraction_prompt_version":"geo.observation.extract.v7",
                    "source_sha256":sha256_hex(br#"{"messages":[]}"#)
                },
                "nested_canary":"HELDOUT_NESTED_EVIDENCE_CANARY"
            });
            if index == 4 {
                proof["question_sha256"] = serde_json::json!("tampered");
            }
            attempts.insert(
                target.target_id,
                vec![ChannelAttempt {
                    attempt_id: Uuid::new_v4(),
                    target_id: target.target_id,
                    claimed_at: now,
                    outcome: Some(ChannelOutcome {
                        status: ChannelOutcomeStatus::Observed,
                        detail: Some("HELDOUT_DETAIL_CANARY".into()),
                        occurred_at: now,
                        raw_answer: Some(
                            if index == 1 {
                                "HELDOUT_ANSWER_CANARY"
                            } else {
                                "observed answer"
                            }
                            .into(),
                        ),
                        citations: vec!["HELDOUT_CITATION_CANARY".into()],
                        public_url: None,
                        screenshot_ref: Some("HELDOUT_SCREENSHOT_CANARY".into()),
                        connector_version: Some("official_search_verified.v1".into()),
                        runner_evidence: vec![
                            proof,
                            serde_json::json!({
                                "kind":"observation_extraction","method":"llm_grounded",
                                "model":"synthetic-extractor",
                                "prompt_version":"geo.observation.extract.v7",
                                "source_sha256":sha256_hex(br#"{"messages":[]}"#),
                                "source_json":r#"{"messages":[]}"#,
                                "surface":"model_api",
                                "refs":[{"pointer":"/messages","quote":"synthetic"}]
                            }),
                        ],
                        fixture: index == 3,
                    }),
                    received_at: Some(now),
                }],
            );
        }
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(plan.project_id),
        );
        let projected = optimization_eligible_projection(&scope, &plan, &attempts, now).unwrap();
        let foreign = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(ProjectId::new(Uuid::new_v4())),
        );
        assert!(optimization_eligible_projection(&foreign, &plan, &attempts, now).is_err());
        assert_eq!(projected.observations.len(), 1);
        assert_eq!(projected.observations[0].target_id, targets[0].target_id);
        let serialized = serde_json::to_string(&projected).unwrap();
        for canary in ["HELDOUT", "CANARY", "observed answer", "eligible"] {
            assert!(!serialized.contains(canary));
        }
        // Only the current evidence schema and matching extraction audit count.
        for schema in ["geo.measure.official_search.v4"] {
            let mut semantic_attempts = attempts.clone();
            let outcome = semantic_attempts.get_mut(&targets[0].target_id).unwrap()[0]
                .outcome
                .as_mut()
                .unwrap();
            let source = r#"{"messages":[]}"#;
            let digest = sha256_hex(source.as_bytes());
            let proof = &mut outcome.runner_evidence[0];
            proof["schema_version"] = serde_json::json!(schema);
            proof["search_event"] = serde_json::json!({
                "kind":"official_search_event",
                "provenance":"live",
                "source":"browser_response_ai",
                "search_used":"yes",
                "observed_at":now,
                "request_model":proof["model"],
                "request_question_sha256":proof["question_sha256"],
                "extraction_model":"synthetic-extractor",
                "extraction_prompt_version":"geo.observation.extract.v7",
                "source_sha256":digest
            });
            outcome.runner_evidence[1] = serde_json::json!({
                "kind":"observation_extraction",
                "method":"llm_grounded",
                "model":"synthetic-extractor",
                "prompt_version":"geo.observation.extract.v7",
                "source_sha256":digest,
                "source_json":source,
                "surface":"model_api",
                "refs":[{"pointer":"/messages","quote":"synthetic"}]
            });
            assert_eq!(
                optimization_eligible_projection(&scope, &plan, &semantic_attempts, now)
                    .unwrap()
                    .observations
                    .len(),
                1,
                "{schema}"
            );
            for retired in [
                "geo.measure.official_search.v1",
                "geo.measure.official_search.v2",
                "geo.measure.official_search.v3",
            ] {
                let mut invalid = semantic_attempts.clone();
                invalid.get_mut(&targets[0].target_id).unwrap()[0]
                    .outcome
                    .as_mut()
                    .unwrap()
                    .runner_evidence[0]["schema_version"] = serde_json::json!(retired);
                assert!(
                    optimization_eligible_projection(&scope, &plan, &invalid, now)
                        .unwrap()
                        .observations
                        .is_empty()
                );
            }
            let mutations = [
                ("request_model", "different"),
                ("request_question_sha256", "different"),
                ("source_sha256", "different"),
                ("extraction_model", ""),
                ("source", "different"),
                ("search_used", "no"),
                ("search_used", "unknown"),
                ("extraction_prompt_version", "geo.observation.extract.v2"),
                ("extraction_prompt_version", "geo.observation.extract.v3"),
            ];
            for (field, value) in mutations {
                let mut invalid = semantic_attempts.clone();
                invalid.get_mut(&targets[0].target_id).unwrap()[0]
                    .outcome
                    .as_mut()
                    .unwrap()
                    .runner_evidence[0]["search_event"][field] = serde_json::json!(value);
                assert!(
                    optimization_eligible_projection(&scope, &plan, &invalid, now)
                        .unwrap()
                        .observations
                        .is_empty(),
                    "{schema}: {field}"
                );
            }
            semantic_attempts.get_mut(&targets[0].target_id).unwrap()[0]
                .outcome
                .as_mut()
                .unwrap()
                .runner_evidence
                .pop();
            assert!(
                optimization_eligible_projection(&scope, &plan, &semantic_attempts, now)
                    .unwrap()
                    .observations
                    .is_empty()
            );
        }
    }

    #[tokio::test]
    async fn publication_binding_is_scoped_write_once_and_survives_outcome() {
        let repo = MemoryChannelJobRepository::default();
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let foreign = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let measurement = Uuid::new_v4();
        let now = Utc::now();
        repo.create_plan(
            &scope,
            ChannelPlan {
                plan_id: Uuid::new_v4(),
                project_id: scope.project_id.unwrap(),
                cycle_id: Uuid::new_v4(),
                input_hash: "fixture".into(),
                revision: 1,
                created_at: now,
                targets: vec![
                    ChannelTarget {
                        target_id: first,
                        input: ChannelTargetInput::Publish {
                            placement_slot: "primary".into(),
                            source_id: Uuid::new_v4(),
                            source_version_id: Uuid::new_v4(),
                            platform: "fixture".into(),
                            account_id: Uuid::new_v4(),
                            title: "title".into(),
                            body: "body".into(),
                            body_sha256: "fixture".into(),
                        },
                    },
                    ChannelTarget {
                        target_id: second,
                        input: ChannelTargetInput::Publish {
                            placement_slot: "primary".into(),
                            source_id: Uuid::new_v4(),
                            source_version_id: Uuid::new_v4(),
                            platform: "fixture".into(),
                            account_id: Uuid::new_v4(),
                            title: "title".into(),
                            body: "body".into(),
                            body_sha256: "fixture".into(),
                        },
                    },
                    ChannelTarget {
                        target_id: measurement,
                        input: ChannelTargetInput::Measure {
                            account_id: Uuid::new_v4(),
                            provider: "fixture".into(),
                            model: "fixture".into(),
                            surface: "web".into(),
                            search_mode: "off".into(),
                            protocol_version: "v1".into(),
                            question_set_version: "v1".into(),
                            question: "question".into(),
                            market: "generic".into(),
                            language: "en".into(),
                            scheduled_at: now,
                            sample_ordinal: 0,
                            question_binding: None,
                        },
                    },
                ],
            },
        )
        .await
        .unwrap();
        let attempt = Uuid::new_v4();
        let measured = Uuid::new_v4();
        repo.claim(&scope, first, attempt, now).await.unwrap();
        repo.claim(&scope, measurement, measured, now)
            .await
            .unwrap();
        assert!(
            repo.get_publication_binding(&scope, first, attempt)
                .await
                .unwrap()
                .is_none()
        );
        let envelope = ChannelSecret::new(vec![1, 2, 3]);
        repo.store_publication_binding(&scope, first, attempt, envelope.clone())
            .await
            .unwrap();
        repo.store_publication_binding(&scope, first, attempt, envelope.clone())
            .await
            .unwrap();
        assert_eq!(
            repo.store_publication_binding(&scope, first, attempt, ChannelSecret::new(vec![4]))
                .await
                .unwrap_err()
                .code,
            crate::ErrorCode::Conflict
        );
        for (tested_scope, target) in [(&foreign, first), (&scope, second)] {
            assert_eq!(
                repo.get_publication_binding(tested_scope, target, attempt)
                    .await
                    .err()
                    .unwrap()
                    .code,
                crate::ErrorCode::NotFound
            );
        }
        assert_eq!(
            repo.store_publication_binding(
                &scope,
                measurement,
                measured,
                ChannelSecret::new(vec![4])
            )
            .await
            .unwrap_err()
            .code,
            crate::ErrorCode::InvalidRequest
        );
        repo.finish(
            &scope,
            first,
            attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Unknown,
                detail: None,
                occurred_at: now,
                raw_answer: None,
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: None,
                runner_evidence: vec![],
                fixture: true,
            },
            now,
        )
        .await
        .unwrap();
        assert_eq!(
            repo.get_publication_binding(&scope, first, attempt)
                .await
                .unwrap()
                .unwrap()
                .encrypted_bytes(),
            envelope.encrypted_bytes()
        );
        repo.store_publication_binding(&scope, first, attempt, envelope)
            .await
            .unwrap();
        let second_attempt = Uuid::new_v4();
        repo.claim(&scope, second, second_attempt, now)
            .await
            .unwrap();
        repo.finish(
            &scope,
            second,
            second_attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Unknown,
                detail: None,
                occurred_at: now,
                raw_answer: None,
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: None,
                runner_evidence: vec![],
                fixture: true,
            },
            now,
        )
        .await
        .unwrap();
        assert_eq!(
            repo.store_publication_binding(
                &scope,
                second,
                second_attempt,
                ChannelSecret::new(vec![9])
            )
            .await
            .unwrap_err()
            .code,
            crate::ErrorCode::Conflict
        );
    }

    #[tokio::test]
    async fn generated_memory_target_is_idempotent_and_uses_publication_account_lease() {
        let repo = MemoryChannelJobRepository::default();
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let cycle = Uuid::new_v4();
        let account = Uuid::new_v4();
        let command = Uuid::new_v4();
        let target = ChannelTarget {
            target_id: command,
            input: ChannelTargetInput::GeneratedPublish {
                placement_slot: "primary".into(),
                content_revision_id: Uuid::new_v4(),
                variant_id: Uuid::new_v4(),
                publication_intent_id: Uuid::new_v4(),
                distribution_target_id: Uuid::new_v4(),
                origin_request_id: None,
                platform: "zhihu".into(),
                account_id: account,
                title: "title".into(),
                body: "body".into(),
                body_sha256: "hash".into(),
                payload_hash: "payload".into(),
                evidence: vec![],
                rich_payload: None,
            },
        };
        let measurement = ChannelPlan {
            plan_id: Uuid::new_v4(),
            project_id: scope.project_id.unwrap(),
            cycle_id: cycle,
            input_hash: "separate".into(),
            revision: 1,
            created_at: Utc::now(),
            targets: vec![],
        };
        repo.create_plan(&scope, measurement.clone()).await.unwrap();
        assert_eq!(
            repo.insert_generated_target(&scope, cycle, command, target.clone())
                .await
                .unwrap(),
            target
        );
        assert_eq!(
            repo.insert_generated_target(&scope, cycle, command, target.clone())
                .await
                .unwrap(),
            target
        );
        assert_eq!(
            repo.get_plan(&scope, cycle).await.unwrap(),
            Some(measurement)
        );
        assert_eq!(
            repo.scan_pending(None, Utc::now(), 10).await.unwrap().len(),
            1
        );
        let now = Utc::now();
        let reservation = Uuid::new_v4();
        repo.reserve_account(
            &scope,
            account,
            reservation,
            now,
            now + chrono::Duration::seconds(30),
        )
        .await
        .unwrap();
        let attempt = Uuid::new_v4();
        repo.claim_reserved(&scope, command, attempt, reservation, now)
            .await
            .unwrap();
        assert_eq!(
            repo.1.lock().await[&(scope.operator_id.as_uuid(), account)],
            (reservation, now + CHANNEL_EXECUTION_LEASE),
            "publication retains its five-minute execution lease"
        );
        assert!(repo.scan_pending(None, now, 10).await.unwrap().is_empty());
        assert!(
            repo.claim(&scope, command, Uuid::new_v4(), now)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn frozen_denominator_and_crash_unknown() {
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let cycle = Uuid::new_v4();
        let target_id = Uuid::new_v4();
        let repo = MemoryChannelJobRepository::default();
        repo.create_plan(
            &scope,
            ChannelPlan {
                plan_id: Uuid::new_v4(),
                project_id: scope.project_id.unwrap(),
                cycle_id: cycle,
                input_hash: "a".into(),
                revision: 1,
                created_at: Utc::now(),
                targets: vec![ChannelTarget {
                    target_id,
                    input: ChannelTargetInput::Publish {
                        placement_slot: "primary".into(),
                        source_id: Uuid::new_v4(),
                        source_version_id: Uuid::new_v4(),
                        platform: "zhihu".into(),
                        account_id: Uuid::new_v4(),
                        title: "t".into(),
                        body: "b".into(),
                        body_sha256: "h".into(),
                    },
                }],
            },
        )
        .await
        .unwrap();
        let before = Utc::now();
        let attempt = Uuid::new_v4();
        repo.claim(&scope, target_id, attempt, Utc::now())
            .await
            .unwrap();
        assert_eq!(
            repo.cycle_inputs(&scope, cycle, before)
                .await
                .unwrap()
                .publications
                .unwrap()[0]
                .status,
            ReportPublicationStatus::Planned
        );
        assert_eq!(
            repo.cycle_inputs(&scope, cycle, Utc::now())
                .await
                .unwrap()
                .publications
                .unwrap()[0]
                .status,
            ReportPublicationStatus::Unknown
        );
        assert!(
            repo.claim(&scope, target_id, Uuid::new_v4(), Utc::now())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn raw_observation_refusal_and_fixture_never_shrink_samples() {
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let cycle_id = Uuid::new_v4();
        let now = Utc::now();
        let repo = MemoryChannelJobRepository::default();
        let input = |ordinal| ChannelTargetInput::Measure {
            account_id: Uuid::new_v4(),
            provider: "kimi".into(),
            model: "fixed".into(),
            surface: "consumer_web".into(),
            search_mode: "web_search".into(),
            protocol_version: "v1".into(),
            question_set_version: "v1".into(),
            question: "Raw prompt".into(),
            market: "global".into(),
            language: "en".into(),
            scheduled_at: now,
            sample_ordinal: ordinal,
            question_binding: None,
        };
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        repo.create_plan(
            &scope,
            ChannelPlan {
                plan_id: Uuid::new_v4(),
                project_id: scope.project_id.unwrap(),
                cycle_id,
                input_hash: "hash".into(),
                revision: 1,
                created_at: now,
                targets: vec![
                    ChannelTarget {
                        target_id: a,
                        input: input(0),
                    },
                    ChannelTarget {
                        target_id: b,
                        input: input(1),
                    },
                ],
            },
        )
        .await
        .unwrap();
        let at = now + chrono::Duration::seconds(1);
        let attempt = Uuid::new_v4();
        repo.claim(&scope, a, attempt, at).await.unwrap();
        repo.finish(
            &scope,
            a,
            attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Refused,
                detail: Some("model refusal".into()),
                occurred_at: at,
                raw_answer: Some("I cannot answer".into()),
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: Some("v1".into()),
                runner_evidence: vec![],
                fixture: false,
            },
            at,
        )
        .await
        .unwrap();
        let result = repo.cycle_inputs(&scope, cycle_id, at).await.unwrap();
        assert_eq!(result.manifests[1].expected_count, Some(2));
        assert_eq!(
            result.measurements.as_ref().unwrap()[0].status,
            ReportMeasurementStatus::Refused
        );
        assert_eq!(
            result.measurements.as_ref().unwrap()[0].evidence[0].kind,
            "observation"
        );
        assert_eq!(
            result.measurements.unwrap()[1].status,
            ReportMeasurementStatus::Pending
        );
        let fixture_attempt = Uuid::new_v4();
        repo.claim(&scope, b, fixture_attempt, at).await.unwrap();
        repo.finish(
            &scope,
            b,
            fixture_attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Observed,
                detail: None,
                occurred_at: at,
                raw_answer: Some("fixture".into()),
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: Some("fixture".into()),
                runner_evidence: vec![],
                fixture: true,
            },
            at,
        )
        .await
        .unwrap();
        let result = repo.cycle_inputs(&scope, cycle_id, at).await.unwrap();
        assert_eq!(
            result.measurements.as_ref().unwrap()[1].evidence[0].kind,
            "channel_execution"
        );
        assert_eq!(result.manifests[1].expected_count, Some(2));
    }

    #[tokio::test]
    async fn account_publication_claim_is_single_flight_across_targets() {
        let scope = TenantScope::new(
            OperatorId::new(Uuid::new_v4()),
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let account_id = Uuid::new_v4();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let input = |source_version_id| ChannelTargetInput::Publish {
            placement_slot: "primary".into(),
            source_id: Uuid::new_v4(),
            source_version_id,
            platform: "zhihu".into(),
            account_id,
            title: "title".into(),
            body: "body".into(),
            body_sha256: "hash".into(),
        };
        let repo = MemoryChannelJobRepository::default();
        repo.create_plan(
            &scope,
            ChannelPlan {
                plan_id: Uuid::new_v4(),
                project_id: scope.project_id.unwrap(),
                cycle_id: Uuid::new_v4(),
                input_hash: "frozen".into(),
                revision: 1,
                created_at: Utc::now(),
                targets: vec![
                    ChannelTarget {
                        target_id: first,
                        input: input(Uuid::new_v4()),
                    },
                    ChannelTarget {
                        target_id: second,
                        input: input(Uuid::new_v4()),
                    },
                ],
            },
        )
        .await
        .unwrap();
        let attempt = Uuid::new_v4();
        repo.claim(&scope, first, attempt, Utc::now())
            .await
            .unwrap();
        assert!(
            repo.claim(&scope, second, Uuid::new_v4(), Utc::now())
                .await
                .is_err()
        );
        repo.finish(
            &scope,
            first,
            attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Unknown,
                detail: Some("ambiguous".into()),
                occurred_at: Utc::now(),
                raw_answer: None,
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: None,
                runner_evidence: vec![],
                fixture: false,
            },
            Utc::now(),
        )
        .await
        .unwrap();
        assert!(
            repo.claim(&scope, second, Uuid::new_v4(), Utc::now())
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn shared_pool_account_is_single_flight_across_projects_and_tenants() {
        let operator = OperatorId::new(Uuid::new_v4());
        let account_id = Uuid::new_v4();
        let first_scope = TenantScope::new(
            operator,
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let other_scope = TenantScope::new(
            operator,
            TenantId::new(Uuid::new_v4()),
            Some(ProjectId::new(Uuid::new_v4())),
        );
        let repo = MemoryChannelJobRepository::default();
        let target_ids = [Uuid::new_v4(), Uuid::new_v4()];
        for (scope, target_id) in [(&first_scope, target_ids[0]), (&other_scope, target_ids[1])] {
            repo.create_plan(
                scope,
                ChannelPlan {
                    plan_id: Uuid::new_v4(),
                    project_id: scope.project_id.unwrap(),
                    cycle_id: Uuid::new_v4(),
                    input_hash: Uuid::new_v4().to_string(),
                    revision: 1,
                    created_at: Utc::now(),
                    targets: vec![ChannelTarget {
                        target_id,
                        input: ChannelTargetInput::Publish {
                            placement_slot: "primary".into(),
                            source_id: Uuid::new_v4(),
                            source_version_id: Uuid::new_v4(),
                            platform: "zhihu".into(),
                            account_id,
                            title: "title".into(),
                            body: "body".into(),
                            body_sha256: "hash".into(),
                        },
                    }],
                },
            )
            .await
            .unwrap();
        }
        let attempt = Uuid::new_v4();
        repo.claim(&first_scope, target_ids[0], attempt, Utc::now())
            .await
            .unwrap();
        assert!(
            repo.claim(&other_scope, target_ids[1], Uuid::new_v4(), Utc::now())
                .await
                .is_err()
        );
        repo.finish(
            &first_scope,
            target_ids[0],
            attempt,
            ChannelOutcome {
                status: ChannelOutcomeStatus::Unknown,
                detail: Some("ambiguous".into()),
                occurred_at: Utc::now(),
                raw_answer: None,
                citations: vec![],
                public_url: None,
                screenshot_ref: None,
                connector_version: None,
                runner_evidence: vec![],
                fixture: false,
            },
            Utc::now(),
        )
        .await
        .unwrap();
        assert!(
            repo.claim(&other_scope, target_ids[1], Uuid::new_v4(), Utc::now())
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn preflight_reservation_is_account_wide_and_stale_owner_cannot_claim() {
        let repo = MemoryChannelJobRepository::default();
        let operator = OperatorId::new(Uuid::new_v4());
        let account_id = Uuid::new_v4();
        let scopes = [0, 1].map(|_| {
            TenantScope::new(
                operator,
                TenantId::new(Uuid::new_v4()),
                Some(ProjectId::new(Uuid::new_v4())),
            )
        });
        let target = Uuid::new_v4();
        repo.create_plan(
            &scopes[0],
            ChannelPlan {
                plan_id: Uuid::new_v4(),
                project_id: scopes[0].project_id.unwrap(),
                cycle_id: Uuid::new_v4(),
                input_hash: "fixture".into(),
                revision: 1,
                created_at: Utc::now(),
                targets: vec![ChannelTarget {
                    target_id: target,
                    input: ChannelTargetInput::Measure {
                        account_id,
                        provider: "fixture".into(),
                        model: "fixture".into(),
                        surface: "consumer_web".into(),
                        search_mode: "web_search".into(),
                        protocol_version: "v1".into(),
                        question_set_version: "v1".into(),
                        question: "Question".into(),
                        market: "US".into(),
                        language: "en".into(),
                        scheduled_at: Utc::now(),
                        sample_ordinal: 0,
                        question_binding: None,
                    },
                }],
            },
        )
        .await
        .unwrap();
        let now = Utc::now();
        let old = Uuid::new_v4();
        repo.reserve_account(
            &scopes[0],
            account_id,
            old,
            now,
            now + chrono::Duration::seconds(2),
        )
        .await
        .unwrap();
        assert!(
            repo.reserve_account(
                &scopes[1],
                account_id,
                Uuid::new_v4(),
                now,
                now + chrono::Duration::minutes(5)
            )
            .await
            .is_err()
        );
        let later = now + chrono::Duration::seconds(3);
        let fresh = Uuid::new_v4();
        repo.reserve_account(
            &scopes[1],
            account_id,
            fresh,
            later,
            later + chrono::Duration::minutes(5),
        )
        .await
        .unwrap();
        assert!(
            repo.claim_reserved(&scopes[0], target, Uuid::new_v4(), old, later)
                .await
                .is_err()
        );
        repo.release_account(&scopes[0], account_id, old)
            .await
            .unwrap();
        let claimed_at = later + chrono::Duration::seconds(299);
        let (first, second) = tokio::join!(
            repo.claim_reserved(&scopes[0], target, Uuid::new_v4(), fresh, claimed_at),
            repo.claim_reserved(&scopes[0], target, Uuid::new_v4(), fresh, claimed_at),
        );
        assert_ne!(
            first.is_ok(),
            second.is_ok(),
            "one-shot claim stays exclusive"
        );
        let expires_at = claimed_at + CHANNEL_MEASUREMENT_LEASE;
        assert_eq!(
            repo.1.lock().await[&(operator.as_uuid(), account_id)],
            (fresh, expires_at),
            "the successful claim renews its exact owner after slow preflight"
        );
        // A failed duplicate claim must not prolong an existing execution.
        assert!(
            repo.claim_reserved(
                &scopes[0],
                target,
                Uuid::new_v4(),
                fresh,
                claimed_at + chrono::Duration::seconds(1),
            )
            .await
            .is_err()
        );
        assert_eq!(
            repo.1.lock().await[&(operator.as_uuid(), account_id)].1,
            expires_at
        );
        assert!(
            repo.reserve_account(
                &scopes[1],
                account_id,
                Uuid::new_v4(),
                expires_at - chrono::Duration::milliseconds(1),
                expires_at + chrono::Duration::seconds(1),
            )
            .await
            .is_err()
        );
        repo.reserve_account(
            &scopes[1],
            account_id,
            Uuid::new_v4(),
            expires_at,
            expires_at + CHANNEL_EXECUTION_LEASE,
        )
        .await
        .unwrap();
    }
}

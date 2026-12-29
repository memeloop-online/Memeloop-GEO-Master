//! Canonical conversation and agent-run contracts.
//!
//! The API and worker use these types as the stable boundary.  Persistence
//! implementations may map their column names to these contracts, but tenant
//! and project ownership must remain explicit on every object.

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    fmt,
    sync::Arc,
};
use tokio::sync::{RwLock, broadcast};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{AppError, OperatorId, ProjectId, TenantId, TenantScope, UserId};

macro_rules! agent_id {
    ($name:ident) => {
        #[derive(
            Debug,
            Clone,
            Copy,
            PartialEq,
            Eq,
            Hash,
            PartialOrd,
            Ord,
            Serialize,
            Deserialize,
            ToSchema,
        )]
        #[schema(value_type = String)]
        pub struct $name(pub Uuid);

        impl $name {
            pub const fn new(value: Uuid) -> Self {
                Self(value)
            }

            pub const fn as_uuid(self) -> Uuid {
                self.0
            }
        }

        impl From<Uuid> for $name {
            fn from(value: Uuid) -> Self {
                Self(value)
            }
        }

        impl From<$name> for Uuid {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl std::str::FromStr for $name {
            type Err = uuid::Error;

            fn from_str(value: &str) -> Result<Self, Self::Err> {
                value.parse().map(Self)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(formatter)
            }
        }
    };
}

agent_id!(ConversationId);
agent_id!(MessageId);
agent_id!(TurnId);
agent_id!(RunId);
agent_id!(ConversationEventId);
agent_id!(AttachmentId);
agent_id!(CheckpointId);
agent_id!(ToolCallLedgerId);

/// A durable object reference.  The object store is intentionally outside the
/// conversation repository; only immutable references are carried in messages.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ObjectRef {
    pub object_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// Attachment metadata accepted on a user message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AttachmentReference {
    pub attachment_id: AttachmentId,
    pub object_id: String,
    pub filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_version: Option<String>,
}

impl AttachmentReference {
    pub fn object_ref(&self) -> ObjectRef {
        ObjectRef {
            object_id: self.object_id.clone(),
            version: self.object_version.clone(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConversationStatus {
    #[default]
    Active,
    Archived,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Assistant,
    System,
    Tool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, Default)]
#[serde(rename_all = "snake_case")]
pub enum TurnStatus {
    #[default]
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, Default)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    #[default]
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeCapabilityStatus {
    Available,
    Missing,
    Unavailable,
}

/// Runtime capability is deliberately separate from run status.  A run can be
/// accepted and durably failed with `capability_missing` while preserving the
/// capability snapshot that was observed at acceptance time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct RuntimeCapability {
    pub status: RuntimeCapabilityStatus,
    pub runtime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl RuntimeCapability {
    pub fn missing(reason: impl Into<String>) -> Self {
        Self {
            status: RuntimeCapabilityStatus::Missing,
            runtime: "deno_core".to_owned(),
            version: None,
            reason: Some(reason.into()),
        }
    }

    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            status: RuntimeCapabilityStatus::Unavailable,
            runtime: "deno_core".to_owned(),
            version: None,
            reason: Some(reason.into()),
        }
    }

    pub fn available(runtime: impl Into<String>, version: Option<String>) -> Self {
        Self {
            status: RuntimeCapabilityStatus::Available,
            runtime: runtime.into(),
            version,
            reason: None,
        }
    }

    pub fn is_available(&self) -> bool {
        self.status == RuntimeCapabilityStatus::Available
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Conversation {
    pub id: ConversationId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_by: Option<UserId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub status: ConversationStatus,
    pub revision: u64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Conversation {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Message {
    pub id: MessageId,
    pub conversation_id: ConversationId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<TurnId>,
    pub role: MessageRole,
    pub content: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentReference>,
    #[serde(default)]
    pub metadata: Value,
    pub sequence: u64,
    pub created_at: DateTime<Utc>,
}

impl Message {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Turn {
    pub id: TurnId,
    pub conversation_id: ConversationId,
    pub root_message_id: MessageId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_turn_id: Option<TurnId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<RunId>,
    pub status: TurnStatus,
    pub cancel_version: u64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Run {
    pub id: RunId,
    pub conversation_id: ConversationId,
    pub turn_id: TurnId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    pub status: RunStatus,
    pub capability: RuntimeCapability,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<AppError>,
    pub cancel_version: u64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Run {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

/// Durable event record used both for replay and live SSE delivery.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ConversationEvent {
    pub id: ConversationEventId,
    pub conversation_id: ConversationId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    pub sequence: u64,
    pub event_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<TurnId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<RunId>,
    pub payload: Value,
    pub occurred_at: DateTime<Utc>,
}

impl ConversationEvent {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

/// A permission or budget verdict recorded before a tool call is attempted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallDecision {
    Allowed,
    Denied,
}

/// Durable lifecycle of one tool call.  `unknown` is a first-class outcome: a
/// crash after an external send and before the receipt must never be retried
/// blindly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallOutcome {
    Intent,
    Attempted,
    Succeeded,
    Failed,
    Unknown,
}

/// A durable run checkpoint.  `(run_id, checkpoint_scope, step_key)` is unique
/// and the checkpoint may only be reused while its input digest still matches.
/// This is host state owned by Rust, never a JavaScript heap snapshot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AgentCheckpoint {
    pub id: CheckpointId,
    pub run_id: RunId,
    pub conversation_id: ConversationId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    pub checkpoint_scope: String,
    pub step_key: String,
    pub input_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_ref: Option<ObjectRef>,
    pub version: u64,
    pub state: Value,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl AgentCheckpoint {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

/// Request payload for storing or refreshing a run checkpoint.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct StoreCheckpoint {
    pub checkpoint_scope: String,
    pub step_key: String,
    pub input_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_ref: Option<ObjectRef>,
    pub state: Value,
}

/// One append-only tool-call ledger entry.  Conversation and turn ownership are
/// derived from the run rather than trusted from the caller.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ToolCallLedgerEntry {
    pub id: ToolCallLedgerId,
    pub run_id: RunId,
    pub turn_id: TurnId,
    pub conversation_id: ConversationId,
    pub operator_id: OperatorId,
    pub tenant_id: TenantId,
    pub project_id: ProjectId,
    pub tool_call_id: String,
    pub tool_name: String,
    pub arguments_hash: String,
    pub idempotency_key_hash: String,
    pub permission: ToolCallDecision,
    pub budget: ToolCallDecision,
    pub intent: Value,
    pub attempt_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_ref: Option<ObjectRef>,
    pub outcome: ToolCallOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_minor: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl ToolCallLedgerEntry {
    pub fn scope(&self) -> TenantScope {
        TenantScope::new(self.operator_id, self.tenant_id, Some(self.project_id))
    }
}

/// Request payload for appending one tool-call ledger entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RecordToolCall {
    pub run_id: RunId,
    pub tool_call_id: String,
    pub tool_name: String,
    pub arguments_hash: String,
    pub idempotency_key_hash: String,
    pub permission: ToolCallDecision,
    pub budget: ToolCallDecision,
    #[serde(default)]
    pub intent: Value,
    #[serde(default)]
    pub attempt_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_ref: Option<ObjectRef>,
    pub outcome: ToolCallOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_minor: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
}

/// Rust-owned immutable identity of a tool invocation. Every transition checks
/// all fields before using an existing ledger entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolCallIdentity {
    pub run_id: RunId,
    pub tool_call_id: String,
    pub tool_name: String,
    pub arguments_hash: String,
    pub idempotency_key_hash: String,
}

impl ToolCallIdentity {
    pub fn from_record(input: &RecordToolCall) -> Self {
        Self {
            run_id: input.run_id,
            tool_call_id: input.tool_call_id.clone(),
            tool_name: input.tool_name.clone(),
            arguments_hash: input.arguments_hash.clone(),
            idempotency_key_hash: input.idempotency_key_hash.clone(),
        }
    }

    pub fn matches(&self, entry: &ToolCallLedgerEntry) -> bool {
        self.run_id == entry.run_id
            && self.tool_call_id == entry.tool_call_id
            && self.tool_name == entry.tool_name
            && self.arguments_hash == entry.arguments_hash
            && self.idempotency_key_hash == entry.idempotency_key_hash
    }
}

pub fn validate_tool_call_identity(identity: &ToolCallIdentity) -> Result<(), AppError> {
    validate_agent_key("tool_call_id", &identity.tool_call_id)?;
    validate_agent_key("tool_name", &identity.tool_name)?;
    validate_agent_digest("arguments_hash", &identity.arguments_hash)?;
    validate_agent_digest("idempotency_key_hash", &identity.idempotency_key_hash)?;
    Ok(())
}

pub fn validate_tool_call_begin(input: &RecordToolCall) -> Result<(), AppError> {
    validate_tool_call_write(input)?;
    if input.outcome != ToolCallOutcome::Intent
        || input.attempt_count != 0
        || input.result_ref.is_some()
        || input.cost_minor.is_some()
        || input.currency.is_some()
    {
        return Err(AppError::invalid_request(
            "tool call intent must not include an attempt, result, or cost",
        ));
    }
    Ok(())
}

pub fn validate_tool_call_finish(outcome: ToolCallOutcome) -> Result<(), AppError> {
    if !matches!(
        outcome,
        ToolCallOutcome::Succeeded | ToolCallOutcome::Failed | ToolCallOutcome::Unknown
    ) {
        return Err(AppError::invalid_request(
            "tool call completion must be succeeded, failed, or unknown",
        ));
    }
    Ok(())
}

/// A durable decision, not a caller-supplied flag, controls the only transition
/// that authorizes a real invocation.
pub fn validate_tool_call_authorized(entry: &ToolCallLedgerEntry) -> Result<(), AppError> {
    if entry.permission != ToolCallDecision::Allowed || entry.budget != ToolCallDecision::Allowed {
        return Err(AppError::forbidden(
            "tool call permission or budget was denied",
        ));
    }
    Ok(())
}

/// Bounded identifier for a checkpoint scope, step or tool call.
fn validate_agent_key(field: &str, value: &str) -> Result<(), AppError> {
    if value.trim().is_empty() || value.chars().count() > 200 {
        return Err(AppError::invalid_request(format!(
            "{field} must be between 1 and 200 characters"
        )));
    }
    Ok(())
}

/// Opaque digest of an input, argument list, idempotency key or serialized
/// request.  The repository never inspects the digest, only its stability.
fn validate_agent_digest(field: &str, value: &str) -> Result<(), AppError> {
    if value.trim().is_empty() || value.chars().count() > 512 {
        return Err(AppError::invalid_request(format!(
            "{field} must be between 1 and 512 characters"
        )));
    }
    Ok(())
}

/// The longest message body either repository will persist.  Named once so the
/// user and assistant paths cannot disagree about it.
pub const MAX_MESSAGE_CHARS: usize = 100_000;

/// Shared validation for a user message submission.  Both the in-memory and the
/// PostgreSQL repository call this so their rejections cannot drift apart.
/// Returns the trimmed content that must be persisted.
pub fn validate_append_message(input: &AppendMessage) -> Result<String, AppError> {
    let content = input.content.trim().to_owned();
    if content.is_empty() && input.attachments.is_empty() {
        return Err(AppError::invalid_request(
            "message content or at least one attachment is required",
        ));
    }
    if content.chars().count() > MAX_MESSAGE_CHARS {
        return Err(AppError::invalid_request(format!(
            "message content must be at most {MAX_MESSAGE_CHARS} characters"
        )));
    }
    if input.attachments.len() > 100 {
        return Err(AppError::invalid_request(
            "a message may contain at most 100 attachments",
        ));
    }
    let mut attachment_ids = std::collections::HashSet::new();
    for attachment in &input.attachments {
        if !attachment_ids.insert(attachment.attachment_id) {
            return Err(AppError::invalid_request(
                "attachment IDs must be unique within a message",
            ));
        }
        if attachment.object_id.trim().is_empty() || attachment.object_id.chars().count() > 500 {
            return Err(AppError::invalid_request(
                "attachment object_id must be between 1 and 500 characters",
            ));
        }
        if attachment.filename.trim().is_empty() || attachment.filename.chars().count() > 512 {
            return Err(AppError::invalid_request(
                "attachment filename must be between 1 and 512 characters",
            ));
        }
        if attachment
            .size_bytes
            .is_some_and(|size| size > 100 * 1024 * 1024)
        {
            return Err(AppError::invalid_request(
                "attachment size_bytes must be at most 100 MiB",
            ));
        }
    }
    Ok(content)
}

/// Shared validation for a persisted message body that has no attachment
/// escape hatch.  A user message may be attachment-only; an answer may not,
/// because an assistant message with nothing in it is indistinguishable from a
/// fabricated one.  Both repositories call this so their rejections cannot
/// drift apart.  Returns the trimmed content that must be persisted.
pub fn validate_message_content(content: &str) -> Result<String, AppError> {
    let content = content.trim().to_owned();
    if content.is_empty() {
        return Err(AppError::invalid_request(
            "message content must not be empty",
        ));
    }
    if content.chars().count() > MAX_MESSAGE_CHARS {
        return Err(AppError::invalid_request(format!(
            "message content must be at most {MAX_MESSAGE_CHARS} characters"
        )));
    }
    Ok(content)
}

/// Shared validation for a checkpoint write.  Both the in-memory and the
/// PostgreSQL repository call this so their rejections cannot drift apart.
pub fn validate_checkpoint_write(input: &StoreCheckpoint) -> Result<(), AppError> {
    validate_agent_key("checkpoint_scope", &input.checkpoint_scope)?;
    validate_agent_key("step_key", &input.step_key)?;
    validate_agent_digest("input_hash", &input.input_hash)?;
    validate_object_ref(input.result_ref.as_ref())?;
    Ok(())
}

/// Shared validation for a tool-call ledger append.
pub fn validate_tool_call_write(input: &RecordToolCall) -> Result<(), AppError> {
    validate_agent_key("tool_call_id", &input.tool_call_id)?;
    validate_agent_key("tool_name", &input.tool_name)?;
    validate_agent_digest("arguments_hash", &input.arguments_hash)?;
    validate_agent_digest("idempotency_key_hash", &input.idempotency_key_hash)?;
    validate_object_ref(input.result_ref.as_ref())?;
    if input.currency.as_ref().is_some_and(|currency| {
        currency.chars().count() != 3
            || !currency
                .chars()
                .all(|character| character.is_ascii_uppercase())
    }) {
        return Err(AppError::invalid_request(
            "currency must be a three letter uppercase code",
        ));
    }
    if input.cost_minor.is_some_and(|cost| cost < 0) {
        return Err(AppError::invalid_request("cost_minor must not be negative"));
    }
    Ok(())
}

fn validate_object_ref(object_ref: Option<&ObjectRef>) -> Result<(), AppError> {
    let Some(object_ref) = object_ref else {
        return Ok(());
    };
    if object_ref.object_id.trim().is_empty() || object_ref.object_id.chars().count() > 500 {
        return Err(AppError::invalid_request(
            "object_id must be between 1 and 500 characters",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, Default)]
pub struct CreateConversation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AppendMessage {
    pub content: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentReference>,
    #[serde(default)]
    pub metadata: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SubmitAcceptance {
    pub conversation: Conversation,
    pub message: Message,
    pub turn: Turn,
    pub run: Run,
    pub events_url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ConversationDetail {
    pub conversation: Conversation,
    pub messages: Vec<Message>,
    pub turns: Vec<Turn>,
    pub runs: Vec<Run>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub measurement_receipts: Vec<crate::MeasurementRunReceipt>,
}

/// What one turn needs in order to run.
///
/// Assembled by the executor from the run the repository actually claimed, not
/// from the request: a runtime is never told an identifier or a scope the store
/// did not accept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TurnInput {
    pub conversation_id: ConversationId,
    pub message_id: MessageId,
    pub turn_id: TurnId,
    pub run_id: RunId,
    pub prompt: String,
    #[serde(default)]
    pub attachments: Vec<AttachmentReference>,
    #[serde(default)]
    pub history: Vec<TurnHistoryMessage>,
    #[serde(default)]
    pub history_omitted_turns: usize,
}

const MEASUREMENT_RESOURCES: &str = "\n\n[Application measurement resources]";

fn measurement_report_reference(value: &Value) -> Option<String> {
    #[derive(Deserialize, Serialize)]
    struct MeasurementReport {
        report_id: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        question_target_id: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        correction_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        recommendation: Option<Recommendation>,
    }

    #[derive(Deserialize, Serialize)]
    struct Recommendation {
        attempt_id: Option<Uuid>,
        kind: crate::MeasurementTargetKind,
        mention_order: std::num::NonZeroU32,
        #[serde(skip_serializing_if = "Option::is_none")]
        citation_index: Option<u32>,
    }

    let fields = value.as_object()?;
    let report = MeasurementReport::deserialize(value).ok()?;
    // Never turn a malformed narrower selection into a whole-report reference.
    if report.report_id.is_nil()
        || report.question_target_id.is_some_and(|id| id.is_nil())
        || fields.get("question_target_id").is_some_and(Value::is_null)
    {
        return None;
    }
    if fields.contains_key("correction_id") {
        let id = report.correction_id.as_deref()?;
        if report.question_target_id.is_none()
            || fields.contains_key("recommendation")
            || id.len() != 64
            || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return None;
        }
    }
    if let Some(item) = fields.get("recommendation") {
        let selection = report.recommendation.as_ref()?;
        if report.question_target_id.is_none()
            || item.get("attempt_id").is_none()
            || selection.attempt_id.is_some_and(|id| id.is_nil())
            || item.get("citation_index").is_some_and(Value::is_null)
        {
            return None;
        }
    }
    serde_json::to_string(&report).ok()
}

impl TurnInput {
    /// A saved user selection locates evidence, never authorizes access or proves attribution.
    pub fn message_prompt(role: MessageRole, mut content: String, metadata: &Value) -> String {
        #[derive(Deserialize, Serialize)]
        struct MeasurementSource {
            plan_id: Uuid,
            target_id: Uuid,
            revision_id: Uuid,
            citation_index: u32,
        }

        if role == MessageRole::Assistant {
            let plans = metadata
                .get("measurement_plans")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|entry| entry.get("plan_id")?.as_str()?.parse::<Uuid>().ok())
                .filter(|id| !id.is_nil())
                .collect::<BTreeSet<_>>();
            if !plans.is_empty() {
                content.push_str(MEASUREMENT_RESOURCES);
                for plan in plans {
                    content.push_str(&format!("\nmeasurement_plan: {plan}"));
                }
            }
        } else if role == MessageRole::User
            && let Some(value) = metadata.get("measurement_report")
            && let Some(reference) = measurement_report_reference(value)
        {
            content.push_str(MEASUREMENT_RESOURCES);
            content.push_str("\nmeasurement_report: ");
            content.push_str(&reference);
        } else if role == MessageRole::User
            && let Some(plan) = metadata.get("measurement_plan_id")
            && let Ok(plan) = Uuid::deserialize(plan)
            && !plan.is_nil()
        {
            content.push_str(MEASUREMENT_RESOURCES);
            content.push_str(&format!("\nmeasurement_plan: {plan}"));
        } else if role == MessageRole::User
            && let Some(value) = metadata.get("measurement_source")
            && value.is_object()
            && let Ok(source) = MeasurementSource::deserialize(value)
            && !source.plan_id.is_nil()
            && !source.target_id.is_nil()
            && !source.revision_id.is_nil()
            && let Ok(reference) = serde_json::to_string(&source)
        {
            content.push_str(MEASUREMENT_RESOURCES);
            content.push_str("\nmeasurement_source: ");
            content.push_str(&reference);
        }
        content
    }
}

/// Durable text and application resource references, never attachment authority
/// or model instructions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TurnHistoryMessage {
    pub message_id: MessageId,
    pub role: MessageRole,
    pub content: String,
    pub root_message_id: MessageId,
    pub sequence: u64,
}

pub const MAX_HISTORY_TURNS: usize = 20;
pub const MAX_HISTORY_BYTES: usize = 128 * 1024;

impl ConversationDetail {
    /// Rebuild the exact accepted input from scoped durable records. This is
    /// input reconstruction, not permission to re-execute a terminal run.
    pub fn turn_input(&self, run_id: RunId) -> Result<TurnInput, AppError> {
        let run = self
            .runs
            .iter()
            .find(|run| {
                run.id == run_id
                    && run.conversation_id == self.conversation.id
                    && run.scope() == self.conversation.scope()
            })
            .ok_or_else(|| AppError::not_found("run not found in conversation"))?;
        let turn = self
            .turns
            .iter()
            .find(|turn| {
                turn.id == run.turn_id
                    && turn.run_id == Some(run.id)
                    && turn.conversation_id == self.conversation.id
            })
            .ok_or_else(|| AppError::not_found("run turn not found"))?;
        let message = self
            .messages
            .iter()
            .find(|message| {
                message.id == turn.root_message_id
                    && message.conversation_id == self.conversation.id
                    && message.turn_id == Some(turn.id)
                    && message.role == MessageRole::User
                    && message.scope() == self.conversation.scope()
            })
            .ok_or_else(|| AppError::not_found("run input message not found"))?;
        let (history, history_omitted_turns) = self.completed_history(turn.id, message.sequence);
        Ok(TurnInput {
            conversation_id: self.conversation.id,
            message_id: message.id,
            turn_id: turn.id,
            run_id: run.id,
            prompt: TurnInput::message_prompt(
                message.role,
                message.content.clone(),
                &message.metadata,
            ),
            attachments: message.attachments.clone(),
            history,
            history_omitted_turns,
        })
    }

    fn completed_history(
        &self,
        current_turn_id: TurnId,
        before_sequence: u64,
    ) -> (Vec<TurnHistoryMessage>, usize) {
        let scope = self.conversation.scope();
        let mut pairs = Vec::new();
        for turn in &self.turns {
            if turn.id == current_turn_id
                || turn.conversation_id != self.conversation.id
                || turn.status != TurnStatus::Succeeded
                || self
                    .turns
                    .iter()
                    .filter(|other| other.id == turn.id)
                    .count()
                    != 1
            {
                continue;
            }
            let mut runs = self.runs.iter().filter(|run| Some(run.id) == turn.run_id);
            let Some(run) = runs.next() else { continue };
            if runs.next().is_some()
                || run.turn_id != turn.id
                || run.conversation_id != self.conversation.id
                || run.scope() != scope
                || run.status != RunStatus::Succeeded
            {
                continue;
            }
            let mut roots = self
                .messages
                .iter()
                .filter(|item| item.id == turn.root_message_id);
            let Some(root) = roots.next() else { continue };
            let mut answers = self.messages.iter().filter(|item| {
                item.turn_id == Some(turn.id) && item.role == MessageRole::Assistant
            });
            let Some(answer) = answers.next() else {
                continue;
            };
            if roots.next().is_some()
                || answers.next().is_some()
                || root.role != MessageRole::User
                || root.turn_id != Some(turn.id)
                || answer.id == root.id
                || root.sequence >= answer.sequence
                || answer.sequence >= before_sequence
                || answer.content.trim().is_empty()
                || [root, answer].iter().any(|item| {
                    item.conversation_id != self.conversation.id
                        || item.scope() != scope
                        || self
                            .messages
                            .iter()
                            .filter(|other| other.id == item.id)
                            .count()
                            != 1
                })
            {
                continue;
            }
            pairs.push([root, answer]);
        }
        pairs.sort_by_key(|pair| (pair[0].sequence, pair[0].id));
        // Valid repository turns never overlap. Reject an earlier malformed
        // pair rather than emitting non-monotonic message order to the runtime.
        let mut next_root_sequence = before_sequence;
        pairs = pairs
            .into_iter()
            .rev()
            .filter(|pair| {
                let valid = pair[1].sequence < next_root_sequence;
                next_root_sequence = pair[0].sequence;
                valid
            })
            .collect();
        pairs.reverse();
        let eligible = pairs.len();
        let mut history = Vec::new();
        // Stop at the first oversized pair: retain a contiguous newest suffix,
        // never skip a large recent turn to smuggle older context back in.
        for pair in pairs.into_iter().rev().take(MAX_HISTORY_TURNS) {
            let messages = pair.map(|item| TurnHistoryMessage {
                message_id: item.id,
                role: item.role,
                content: TurnInput::message_prompt(item.role, item.content.clone(), &item.metadata),
                root_message_id: pair[0].id,
                sequence: item.sequence,
            });
            history.splice(0..0, messages);
            if serde_json::to_vec(&history).map_or(true, |bytes| bytes.len() > MAX_HISTORY_BYTES) {
                history.drain(0..2);
                break;
            }
        }
        let omitted = eligible - history.len() / 2;
        (history, omitted)
    }
}

/// What a runtime reports back for a turn that ran.
///
/// The content is not optional: there is no "succeeded with nothing to show"
/// shape, because a run that produced no answer is indistinguishable from a
/// fabricated one once it is persisted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TurnReport {
    pub content: String,
    #[serde(default)]
    pub metadata: Value,
}

/// The terminal outcome of one run.
///
/// Deliberately has no "succeeded without an answer" variant, so an answer and
/// a success cannot be recorded separately from each other.
#[derive(Debug, Clone, PartialEq)]
pub enum RunCompletion {
    Succeeded { content: String, metadata: Value },
    Failed { error: AppError },
}

/// Everything one terminal transition wrote, so a caller can report what
/// happened without re-reading the store.
#[derive(Debug, Clone, PartialEq)]
pub struct RunTransition {
    pub run: Run,
    pub turn: Turn,
    pub message: Option<Message>,
}

/// The boundary for a Rust-hosted runtime worker.  The API never fabricates a
/// model answer: when the capability is missing it records a failed run.
#[async_trait]
pub trait AgentRuntime: Send + Sync {
    async fn capability(&self) -> RuntimeCapability;

    /// Runs exactly one turn and reports what it produced.
    ///
    /// This lives on the runtime rather than beside it so that a configuration
    /// cannot report `available` without also being the thing that runs a turn.
    /// An assembly with no executor reports `capability_missing`, and the
    /// repository then refuses the work up front instead of accepting runs
    /// nothing will ever drive.
    async fn run_turn(&self, scope: &TenantScope, input: TurnInput)
    -> Result<TurnReport, AppError>;

    /// The executor's run-scoped stop signal. Existing runtime adapters retain
    /// their normal implementation; embedded runtimes can also interrupt an
    /// isolate while a turn is suspended or executing synchronous JavaScript.
    async fn run_turn_with_cancellation(
        &self,
        scope: &TenantScope,
        input: TurnInput,
        _cancellation: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<TurnReport, AppError> {
        self.run_turn(scope, input).await
    }
}

#[derive(Debug, Default)]
pub struct MissingAgentRuntime;

/// The one reason an unconfigured assembly gives, whether it is refusing work at
/// acceptance time or reporting why a turn could not run.
pub const RUNTIME_NOT_CONFIGURED: &str = "embedded JavaScript runtime is not configured";

#[async_trait]
impl AgentRuntime for MissingAgentRuntime {
    async fn capability(&self) -> RuntimeCapability {
        RuntimeCapability::missing(RUNTIME_NOT_CONFIGURED)
    }

    async fn run_turn(
        &self,
        _scope: &TenantScope,
        _input: TurnInput,
    ) -> Result<TurnReport, AppError> {
        Err(AppError::capability_missing(RUNTIME_NOT_CONFIGURED))
    }
}

#[async_trait]
pub trait AgentRepository: Send + Sync {
    async fn list_conversations(&self, scope: &TenantScope) -> Result<Vec<Conversation>, AppError>;
    async fn get_conversation(
        &self,
        scope: &TenantScope,
        id: ConversationId,
    ) -> Result<Option<ConversationDetail>, AppError>;
    /// Restore execution input without requiring the whole conversation to be
    /// materialized. Stores can override this to bound durable history reads;
    /// the default preserves compatibility with in-memory implementations.
    async fn load_turn_input(
        &self,
        scope: &TenantScope,
        conversation_id: ConversationId,
        run_id: RunId,
    ) -> Result<TurnInput, AppError> {
        self.get_conversation(scope, conversation_id)
            .await?
            .ok_or_else(|| AppError::not_found("run conversation not found"))?
            .turn_input(run_id)
    }
    async fn create_conversation(
        &self,
        scope: &TenantScope,
        created_by: Option<UserId>,
        input: CreateConversation,
    ) -> Result<Conversation, AppError>;
    async fn append_message(
        &self,
        scope: &TenantScope,
        conversation_id: ConversationId,
        input: AppendMessage,
        idempotency_key_hash: String,
        request_hash: String,
        capability: RuntimeCapability,
    ) -> Result<SubmitAcceptance, AppError>;
    async fn cancel_turn(&self, scope: &TenantScope, turn_id: TurnId) -> Result<Run, AppError>;
    /// Claims a queued run for execution.
    ///
    /// `Queued → Running` is one guarded transition, so claiming is atomic:
    /// `None` means the run was never this caller's to run — already claimed,
    /// already terminal, or cancelled between acceptance and dispatch.  This
    /// transition, not a status check in the caller, is the guard, because a
    /// replayed Idempotency-Key returns the *stored* acceptance whose
    /// `run.status` still reads `queued` long after the run finished.
    async fn begin_run(&self, scope: &TenantScope, run_id: RunId) -> Result<Option<Run>, AppError>;
    /// Narrow scoped status read for the live cancellation watcher. A missing
    /// or inaccessible run cannot be treated as permission to keep working.
    async fn run_status(
        &self,
        scope: &TenantScope,
        run_id: RunId,
    ) -> Result<Option<RunStatus>, AppError>;
    /// Records a run's terminal outcome, its assistant message and the turn's
    /// terminal status together.
    ///
    /// `None` means the run was already terminal — a concurrent `cancel_turn`
    /// won — and nothing at all was written.  Success carries its answer by
    /// construction, so a `succeeded` run with no message and an answer
    /// attached to a still-`running` run are both unrepresentable.  An answer
    /// that fails validation produces a failed run with a typed error and no
    /// message, never a silently truncated one.
    async fn finish_run(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        completion: RunCompletion,
    ) -> Result<Option<RunTransition>, AppError>;
    /// Closes runs that were marked `running` when this process last stopped.
    ///
    /// This is intentionally a process-level operation with no tenant scope:
    /// it is only valid during single-process startup, before the API accepts
    /// work. Deployments with multiple execution replicas must not call it,
    /// because a replica cannot distinguish another live executor's run from
    /// one abandoned by a crashed process.
    async fn reconcile_running_runs(&self) -> Result<u64, AppError>;
    async fn replay_events(
        &self,
        scope: &TenantScope,
        conversation_id: ConversationId,
        after: Option<u64>,
    ) -> Result<Vec<ConversationEvent>, AppError>;
    /// Stores or refreshes one step checkpoint.  Reusing a checkpoint whose
    /// `input_hash` changed is a conflict, never a silent overwrite.
    async fn store_checkpoint(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        checkpoint: StoreCheckpoint,
    ) -> Result<AgentCheckpoint, AppError>;
    /// Loads one checkpoint so a restarted worker can resume without replaying
    /// already completed steps.
    async fn load_checkpoint(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        checkpoint_scope: &str,
        step_key: &str,
    ) -> Result<Option<AgentCheckpoint>, AppError>;
    /// Appends one tool-call ledger entry.  The same `tool_call_id` may be
    /// replayed with the same digests but never with different arguments.
    async fn append_tool_call(
        &self,
        scope: &TenantScope,
        input: RecordToolCall,
    ) -> Result<ToolCallLedgerEntry, AppError>;
    /// Persist an intent before invoking a tool. A replay returns the matching
    /// record even after cancellation; a new intent requires a running run.
    async fn begin_tool_call(
        &self,
        _scope: &TenantScope,
        _input: RecordToolCall,
    ) -> Result<ToolCallLedgerEntry, AppError> {
        Err(AppError::capability_missing(
            "tool call lifecycle is unavailable",
        ))
    }
    /// Exactly one caller can advance Intent to Attempted. `false` means the
    /// attempt has already been claimed or the record is terminal.
    async fn attempt_tool_call(
        &self,
        _scope: &TenantScope,
        _identity: ToolCallIdentity,
    ) -> Result<bool, AppError> {
        Err(AppError::capability_missing(
            "tool call lifecycle is unavailable",
        ))
    }
    /// An in-flight outcome can be recorded even after the run is cancelled.
    async fn finish_tool_call(
        &self,
        _scope: &TenantScope,
        _identity: ToolCallIdentity,
        _outcome: ToolCallOutcome,
    ) -> Result<ToolCallLedgerEntry, AppError> {
        Err(AppError::capability_missing(
            "tool call lifecycle is unavailable",
        ))
    }
    async fn list_tool_calls(
        &self,
        scope: &TenantScope,
        run_id: RunId,
    ) -> Result<Vec<ToolCallLedgerEntry>, AppError>;
    fn subscribe_events(&self) -> broadcast::Receiver<ConversationEvent>;
}

#[derive(Debug, Default)]
struct AgentState {
    conversations: HashMap<ConversationId, Conversation>,
    messages: HashMap<MessageId, Message>,
    turns: HashMap<TurnId, Turn>,
    runs: HashMap<RunId, Run>,
    events: HashMap<ConversationId, Vec<ConversationEvent>>,
    next_message_sequence: HashMap<ConversationId, u64>,
    next_event_sequence: HashMap<ConversationId, u64>,
    idempotent_submissions: HashMap<(String, ConversationId), (String, SubmitAcceptance)>,
    checkpoints: HashMap<(RunId, String, String), AgentCheckpoint>,
    tool_calls: HashMap<(RunId, String), ToolCallLedgerEntry>,
}

/// Development-only in-memory agent repository.  It is intentionally
/// tenant/project filtered at every read and write.
pub struct MemoryAgentRepository {
    state: RwLock<AgentState>,
    events: broadcast::Sender<ConversationEvent>,
}

impl fmt::Debug for MemoryAgentRepository {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MemoryAgentRepository")
            .finish_non_exhaustive()
    }
}

impl Default for MemoryAgentRepository {
    fn default() -> Self {
        let (events, _) = broadcast::channel(512);
        Self {
            state: RwLock::new(AgentState::default()),
            events,
        }
    }
}

impl MemoryAgentRepository {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ConversationEvent> {
        self.events.subscribe()
    }

    async fn emit(
        &self,
        state: &mut AgentState,
        conversation: &Conversation,
        event_type: &str,
        turn_id: Option<TurnId>,
        run_id: Option<RunId>,
        payload: Value,
    ) -> ConversationEvent {
        let next = state
            .next_event_sequence
            .entry(conversation.id)
            .and_modify(|sequence| *sequence += 1)
            .or_insert(1);
        let event = ConversationEvent {
            id: ConversationEventId::from(Uuid::new_v4()),
            conversation_id: conversation.id,
            operator_id: conversation.operator_id,
            tenant_id: conversation.tenant_id,
            project_id: conversation.project_id,
            sequence: *next,
            event_type: event_type.to_owned(),
            turn_id,
            run_id,
            payload,
            occurred_at: Utc::now(),
        };
        state
            .events
            .entry(conversation.id)
            .or_default()
            .push(event.clone());
        let _ = self.events.send(event.clone());
        event
    }

    fn visible(conversation: &Conversation, scope: &TenantScope) -> bool {
        scope.contains(&conversation.scope())
    }

    /// Resolves the run that owns a checkpoint or ledger entry, enforcing the
    /// same tenant/project boundary as every other read.
    fn visible_run(
        state: &AgentState,
        scope: &TenantScope,
        run_id: RunId,
    ) -> Result<Run, AppError> {
        state
            .runs
            .get(&run_id)
            .filter(|run| scope.contains(&run.scope()))
            .cloned()
            .ok_or_else(|| AppError::not_found("run not found"))
    }
}

#[async_trait]
impl AgentRepository for MemoryAgentRepository {
    async fn list_conversations(&self, scope: &TenantScope) -> Result<Vec<Conversation>, AppError> {
        let mut result = self
            .state
            .read()
            .await
            .conversations
            .values()
            .filter(|conversation| Self::visible(conversation, scope))
            .cloned()
            .collect::<Vec<_>>();
        result.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then(left.id.cmp(&right.id))
        });
        Ok(result)
    }

    async fn get_conversation(
        &self,
        scope: &TenantScope,
        id: ConversationId,
    ) -> Result<Option<ConversationDetail>, AppError> {
        let state = self.state.read().await;
        let Some(conversation) = state
            .conversations
            .get(&id)
            .filter(|conversation| Self::visible(conversation, scope))
            .cloned()
        else {
            return Ok(None);
        };
        let mut messages = state
            .messages
            .values()
            .filter(|message| message.conversation_id == id)
            .cloned()
            .collect::<Vec<_>>();
        messages.sort_by_key(|message| message.sequence);
        let mut turns = state
            .turns
            .values()
            .filter(|turn| turn.conversation_id == id)
            .cloned()
            .collect::<Vec<_>>();
        turns.sort_by_key(|turn| turn.created_at);
        let mut runs = state
            .runs
            .values()
            .filter(|run| run.conversation_id == id)
            .cloned()
            .collect::<Vec<_>>();
        runs.sort_by_key(|run| run.created_at);
        Ok(Some(ConversationDetail {
            conversation,
            messages,
            turns,
            runs,
            measurement_receipts: Vec::new(),
        }))
    }

    async fn create_conversation(
        &self,
        scope: &TenantScope,
        created_by: Option<UserId>,
        input: CreateConversation,
    ) -> Result<Conversation, AppError> {
        let project_id = scope
            .project_id
            .ok_or_else(|| AppError::invalid_request("project selector is required"))?;
        let title = input
            .title
            .map(|title| title.trim().to_owned())
            .filter(|title| !title.is_empty());
        if title
            .as_ref()
            .is_some_and(|title| title.chars().count() > 200)
        {
            return Err(AppError::invalid_request(
                "conversation title must be at most 200 characters",
            ));
        }
        let now = Utc::now();
        let conversation = Conversation {
            id: ConversationId::from(Uuid::new_v4()),
            operator_id: scope.operator_id,
            tenant_id: scope.tenant_id,
            project_id,
            created_by,
            title,
            status: ConversationStatus::Active,
            revision: 1,
            created_at: now,
            updated_at: now,
        };
        let mut state = self.state.write().await;
        state
            .conversations
            .insert(conversation.id, conversation.clone());
        self.emit(
            &mut state,
            &conversation,
            "conversation.created",
            None,
            None,
            json!({"conversation_id": conversation.id}),
        )
        .await;
        Ok(conversation)
    }

    async fn append_message(
        &self,
        scope: &TenantScope,
        conversation_id: ConversationId,
        input: AppendMessage,
        idempotency_key_hash: String,
        request_hash: String,
        capability: RuntimeCapability,
    ) -> Result<SubmitAcceptance, AppError> {
        let content = validate_append_message(&input)?;
        let mut state = self.state.write().await;
        let conversation = state
            .conversations
            .get(&conversation_id)
            .filter(|conversation| Self::visible(conversation, scope))
            .cloned()
            .ok_or_else(|| AppError::not_found("conversation not found"))?;
        let idem_key = (idempotency_key_hash, conversation_id);
        if let Some((existing_hash, existing)) = state.idempotent_submissions.get(&idem_key) {
            if existing_hash != &request_hash {
                return Err(AppError::conflict(
                    "Idempotency-Key was already used with a different message request",
                ));
            }
            return Ok(existing.clone());
        }
        if conversation.status != ConversationStatus::Active {
            return Err(AppError::conflict("conversation is archived"));
        }
        let active_turn = state
            .turns
            .values()
            .filter(|turn| turn.conversation_id == conversation_id)
            .filter(|turn| matches!(turn.status, TurnStatus::Queued | TurnStatus::Running))
            .max_by_key(|turn| turn.created_at)
            .map(|turn| turn.id);
        if active_turn.is_some() {
            return Err(AppError::conflict(
                "conversation already has an active turn",
            ));
        }
        let previous_turn_id = state
            .turns
            .values()
            .filter(|turn| turn.conversation_id == conversation_id)
            .max_by_key(|turn| turn.created_at)
            .map(|turn| turn.id);
        let message_sequence = {
            let sequence = state
                .next_message_sequence
                .entry(conversation_id)
                .and_modify(|sequence| *sequence += 1)
                .or_insert(1);
            *sequence
        };
        let turn_id = TurnId::from(Uuid::new_v4());
        let run_id = RunId::from(Uuid::new_v4());
        let now = Utc::now();
        let mut updated_conversation = conversation.clone();
        updated_conversation.revision += 1;
        updated_conversation.updated_at = now;
        state
            .conversations
            .insert(updated_conversation.id, updated_conversation.clone());
        let conversation = updated_conversation;
        let message = Message {
            id: MessageId::from(Uuid::new_v4()),
            conversation_id,
            operator_id: conversation.operator_id,
            tenant_id: conversation.tenant_id,
            project_id: conversation.project_id,
            turn_id: Some(turn_id),
            role: MessageRole::User,
            content,
            attachments: input.attachments,
            metadata: input.metadata,
            sequence: message_sequence,
            created_at: now,
        };
        let mut turn = Turn {
            id: turn_id,
            conversation_id,
            root_message_id: message.id,
            previous_turn_id,
            run_id: Some(run_id),
            status: TurnStatus::Queued,
            cancel_version: 0,
            created_at: now,
            updated_at: now,
        };
        let mut run = Run {
            id: run_id,
            conversation_id,
            turn_id,
            operator_id: conversation.operator_id,
            tenant_id: conversation.tenant_id,
            project_id: conversation.project_id,
            status: RunStatus::Queued,
            capability: capability.clone(),
            error: None,
            cancel_version: 0,
            created_at: now,
            updated_at: now,
        };
        state.messages.insert(message.id, message.clone());
        state.turns.insert(turn.id, turn.clone());
        state.runs.insert(run.id, run.clone());
        self.emit(
            &mut state,
            &conversation,
            "message.created",
            Some(turn.id),
            Some(run.id),
            json!({"message": message}),
        )
        .await;
        self.emit(
            &mut state,
            &conversation,
            "turn.accepted",
            Some(turn.id),
            Some(run.id),
            json!({"turn_id": turn.id, "run_id": run.id}),
        )
        .await;
        if !capability.is_available() {
            let error = AppError::capability_missing(
                capability
                    .reason
                    .clone()
                    .unwrap_or_else(|| "agent runtime is unavailable".to_owned()),
            );
            turn.status = TurnStatus::Failed;
            turn.updated_at = Utc::now();
            run.status = RunStatus::Failed;
            run.error = Some(error.clone());
            run.updated_at = turn.updated_at;
            state.turns.insert(turn.id, turn.clone());
            state.runs.insert(run.id, run.clone());
            self.emit(
                &mut state,
                &conversation,
                "run.failed",
                Some(turn.id),
                Some(run.id),
                json!({"run_id": run.id, "status": run.status, "error": error}),
            )
            .await;
        }
        let acceptance = SubmitAcceptance {
            conversation: conversation.clone(),
            message,
            turn,
            run,
            events_url: format!("/api/v1/agent/conversations/{}/events", conversation.id),
        };
        state
            .idempotent_submissions
            .insert(idem_key, (request_hash, acceptance.clone()));
        Ok(acceptance)
    }

    async fn cancel_turn(&self, scope: &TenantScope, turn_id: TurnId) -> Result<Run, AppError> {
        let mut state = self.state.write().await;
        let turn = state
            .turns
            .get(&turn_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("turn not found"))?;
        let run_id = turn
            .run_id
            .ok_or_else(|| AppError::not_found("run not found"))?;
        let run = state
            .runs
            .get(&run_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("run not found"))?;
        if !scope.contains(&run.scope()) {
            return Err(AppError::not_found("turn not found"));
        }
        if matches!(
            run.status,
            RunStatus::Succeeded | RunStatus::Failed | RunStatus::Cancelled
        ) {
            return Ok(run);
        }
        let conversation = state
            .conversations
            .get(&turn.conversation_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("conversation not found"))?;
        let now = Utc::now();
        let mut cancelled_turn = turn;
        cancelled_turn.status = TurnStatus::Cancelled;
        cancelled_turn.cancel_version += 1;
        cancelled_turn.updated_at = now;
        let mut cancelled_run = run;
        cancelled_run.status = RunStatus::Cancelled;
        cancelled_run.cancel_version = cancelled_turn.cancel_version;
        cancelled_run.updated_at = now;
        state
            .turns
            .insert(cancelled_turn.id, cancelled_turn.clone());
        state.runs.insert(cancelled_run.id, cancelled_run.clone());
        self.emit(
            &mut state,
            &conversation,
            "run.cancelled",
            Some(cancelled_turn.id),
            Some(cancelled_run.id),
            json!({"run_id": cancelled_run.id, "cancel_version": cancelled_run.cancel_version}),
        )
        .await;
        Ok(cancelled_run)
    }

    async fn run_status(
        &self,
        scope: &TenantScope,
        run_id: RunId,
    ) -> Result<Option<RunStatus>, AppError> {
        let state = self.state.read().await;
        Ok(state
            .runs
            .get(&run_id)
            .filter(|run| scope.contains(&run.scope()))
            .map(|run| run.status))
    }

    async fn begin_run(&self, scope: &TenantScope, run_id: RunId) -> Result<Option<Run>, AppError> {
        let mut state = self.state.write().await;
        let Some(run) = state
            .runs
            .get(&run_id)
            .filter(|run| scope.contains(&run.scope()))
            .cloned()
        else {
            return Ok(None);
        };
        if run.status != RunStatus::Queued {
            return Ok(None);
        }
        let conversation = state
            .conversations
            .get(&run.conversation_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("conversation not found"))?;
        let now = Utc::now();
        let mut claimed = run;
        claimed.status = RunStatus::Running;
        claimed.updated_at = now;
        state.runs.insert(claimed.id, claimed.clone());
        if let Some(turn) = state.turns.get_mut(&claimed.turn_id)
            && turn.status == TurnStatus::Queued
        {
            turn.status = TurnStatus::Running;
            turn.updated_at = now;
        }
        self.emit(
            &mut state,
            &conversation,
            "run.running",
            Some(claimed.turn_id),
            Some(claimed.id),
            json!({"run_id": claimed.id, "status": claimed.status}),
        )
        .await;
        Ok(Some(claimed))
    }

    async fn finish_run(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        completion: RunCompletion,
    ) -> Result<Option<RunTransition>, AppError> {
        let mut state = self.state.write().await;
        let Some(run) = state
            .runs
            .get(&run_id)
            .filter(|run| scope.contains(&run.scope()))
            .cloned()
        else {
            return Ok(None);
        };
        // Re-read under the write lock: a `cancel_turn` that landed while the
        // turn was executing has already made this run terminal, and its
        // verdict outranks ours.
        if run.status != RunStatus::Running {
            return Ok(None);
        }
        let conversation = state
            .conversations
            .get(&run.conversation_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("conversation not found"))?;
        let mut turn = state
            .turns
            .get(&run.turn_id)
            .cloned()
            .ok_or_else(|| AppError::not_found("turn not found"))?;

        // An answer that cannot be stored is a failed run, never a truncated
        // one, and never a success with nothing to show.
        let outcome = match completion {
            RunCompletion::Succeeded { content, metadata } => {
                validate_message_content(&content).map(|content| (content, metadata))
            }
            RunCompletion::Failed { error } => Err(error),
        };
        let now = Utc::now();
        let (status, message, error) = match outcome {
            Ok((content, metadata)) => {
                let sequence = {
                    let next = state
                        .next_message_sequence
                        .entry(conversation.id)
                        .and_modify(|sequence| *sequence += 1)
                        .or_insert(1);
                    *next
                };
                let message = Message {
                    id: MessageId::from(Uuid::new_v4()),
                    conversation_id: conversation.id,
                    operator_id: conversation.operator_id,
                    tenant_id: conversation.tenant_id,
                    project_id: conversation.project_id,
                    turn_id: Some(run.turn_id),
                    role: MessageRole::Assistant,
                    content,
                    attachments: Vec::new(),
                    metadata,
                    sequence,
                    created_at: now,
                };
                (RunStatus::Succeeded, Some(message), None)
            }
            Err(error) => (RunStatus::Failed, None, Some(error)),
        };

        let mut finished = run;
        finished.status = status;
        finished.error = error;
        finished.updated_at = now;
        turn.status = match status {
            RunStatus::Succeeded => TurnStatus::Succeeded,
            _ => TurnStatus::Failed,
        };
        turn.updated_at = now;

        let mut updated_conversation = conversation;
        updated_conversation.revision += 1;
        updated_conversation.updated_at = now;

        state.runs.insert(finished.id, finished.clone());
        state.turns.insert(turn.id, turn.clone());
        state
            .conversations
            .insert(updated_conversation.id, updated_conversation.clone());
        if let Some(message) = &message {
            state.messages.insert(message.id, message.clone());
            self.emit(
                &mut state,
                &updated_conversation,
                "message.created",
                Some(turn.id),
                Some(finished.id),
                json!({"message": message}),
            )
            .await;
        }
        let (event_type, payload) = match &finished.error {
            Some(error) => (
                "run.failed",
                json!({"run_id": finished.id, "status": finished.status, "error": error}),
            ),
            None => (
                "run.succeeded",
                json!({"run_id": finished.id, "status": finished.status}),
            ),
        };
        self.emit(
            &mut state,
            &updated_conversation,
            event_type,
            Some(turn.id),
            Some(finished.id),
            payload,
        )
        .await;

        Ok(Some(RunTransition {
            run: finished,
            turn,
            message,
        }))
    }

    async fn reconcile_running_runs(&self) -> Result<u64, AppError> {
        // The memory repository only exists in explicitly single-process
        // development mode, so its whole state is the abandoned-process
        // boundary.  Hold the write lock while transitioning every run so a
        // request cannot claim one between the scan and the update.
        let mut state = self.state.write().await;
        let run_ids = state
            .runs
            .values()
            .filter(|run| run.status == RunStatus::Running)
            .map(|run| run.id)
            .collect::<Vec<_>>();
        let mut reconciled = 0;
        for run_id in run_ids {
            let Some(run) = state.runs.get(&run_id).cloned() else {
                continue;
            };
            let Some(conversation) = state.conversations.get(&run.conversation_id).cloned() else {
                continue;
            };
            let now = Utc::now();
            let error = AppError::new(
                crate::ErrorCode::DependencyUnavailable,
                "run was abandoned when the single-process executor restarted",
            );
            let mut failed = run;
            failed.status = RunStatus::Failed;
            failed.error = Some(error.clone());
            failed.updated_at = now;
            let Some(mut turn) = state.turns.get(&failed.turn_id).cloned() else {
                continue;
            };
            if matches!(turn.status, TurnStatus::Queued | TurnStatus::Running) {
                turn.status = TurnStatus::Failed;
                turn.updated_at = now;
                state.turns.insert(turn.id, turn.clone());
            }
            state.runs.insert(failed.id, failed.clone());
            let mut updated_conversation = conversation;
            updated_conversation.revision += 1;
            updated_conversation.updated_at = now;
            state
                .conversations
                .insert(updated_conversation.id, updated_conversation.clone());
            self.emit(
                &mut state,
                &updated_conversation,
                "run.failed",
                Some(failed.turn_id),
                Some(failed.id),
                json!({"run_id": failed.id, "status": failed.status, "error": error, "reason": "process_restart"}),
            )
            .await;
            reconciled += 1;
        }
        Ok(reconciled)
    }

    async fn replay_events(
        &self,
        scope: &TenantScope,
        conversation_id: ConversationId,
        after: Option<u64>,
    ) -> Result<Vec<ConversationEvent>, AppError> {
        let state = self.state.read().await;
        let conversation = state
            .conversations
            .get(&conversation_id)
            .filter(|conversation| Self::visible(conversation, scope))
            .ok_or_else(|| AppError::not_found("conversation not found"))?;
        let after = after.unwrap_or(0);
        Ok(state
            .events
            .get(&conversation.id)
            .into_iter()
            .flatten()
            .filter(|event| event.sequence > after)
            .cloned()
            .collect())
    }

    async fn store_checkpoint(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        checkpoint: StoreCheckpoint,
    ) -> Result<AgentCheckpoint, AppError> {
        validate_checkpoint_write(&checkpoint)?;
        let mut state = self.state.write().await;
        let run = Self::visible_run(&state, scope, run_id)?;
        let key = (
            run.id,
            checkpoint.checkpoint_scope.clone(),
            checkpoint.step_key.clone(),
        );
        let now = Utc::now();
        let existing = state.checkpoints.get(&key).cloned();
        let stored = match existing {
            Some(existing) if existing.input_hash == checkpoint.input_hash => AgentCheckpoint {
                result_ref: checkpoint.result_ref,
                state: checkpoint.state,
                version: existing.version + 1,
                updated_at: now,
                ..existing
            },
            Some(_) => {
                return Err(AppError::conflict(
                    "checkpoint was already stored for a different input",
                ));
            }
            None => AgentCheckpoint {
                id: CheckpointId::from(Uuid::new_v4()),
                run_id: run.id,
                conversation_id: run.conversation_id,
                operator_id: run.operator_id,
                tenant_id: run.tenant_id,
                project_id: run.project_id,
                checkpoint_scope: checkpoint.checkpoint_scope,
                step_key: checkpoint.step_key,
                input_hash: checkpoint.input_hash,
                result_ref: checkpoint.result_ref,
                version: 1,
                state: checkpoint.state,
                created_at: now,
                updated_at: now,
            },
        };
        state.checkpoints.insert(key, stored.clone());
        Ok(stored)
    }

    async fn load_checkpoint(
        &self,
        scope: &TenantScope,
        run_id: RunId,
        checkpoint_scope: &str,
        step_key: &str,
    ) -> Result<Option<AgentCheckpoint>, AppError> {
        let state = self.state.read().await;
        Self::visible_run(&state, scope, run_id)?;
        Ok(state
            .checkpoints
            .get(&(run_id, checkpoint_scope.to_owned(), step_key.to_owned()))
            .cloned())
    }

    async fn append_tool_call(
        &self,
        scope: &TenantScope,
        input: RecordToolCall,
    ) -> Result<ToolCallLedgerEntry, AppError> {
        validate_tool_call_write(&input)?;
        let mut state = self.state.write().await;
        let run = Self::visible_run(&state, scope, input.run_id)?;
        let key = (run.id, input.tool_call_id.clone());
        if let Some(existing) = state.tool_calls.get(&key) {
            if existing.arguments_hash != input.arguments_hash
                || existing.idempotency_key_hash != input.idempotency_key_hash
            {
                return Err(AppError::conflict(
                    "tool call was already recorded with different arguments",
                ));
            }
            return Ok(existing.clone());
        }
        let now = Utc::now();
        let entry = ToolCallLedgerEntry {
            id: ToolCallLedgerId::from(Uuid::new_v4()),
            run_id: run.id,
            turn_id: run.turn_id,
            conversation_id: run.conversation_id,
            operator_id: run.operator_id,
            tenant_id: run.tenant_id,
            project_id: run.project_id,
            tool_call_id: input.tool_call_id,
            tool_name: input.tool_name,
            arguments_hash: input.arguments_hash,
            idempotency_key_hash: input.idempotency_key_hash,
            permission: input.permission,
            budget: input.budget,
            intent: input.intent,
            attempt_count: input.attempt_count,
            result_ref: input.result_ref,
            outcome: input.outcome,
            cost_minor: input.cost_minor,
            currency: input.currency,
            created_at: now,
            updated_at: now,
        };
        state.tool_calls.insert(key, entry.clone());
        Ok(entry)
    }

    async fn begin_tool_call(
        &self,
        scope: &TenantScope,
        input: RecordToolCall,
    ) -> Result<ToolCallLedgerEntry, AppError> {
        validate_tool_call_begin(&input)?;
        let mut state = self.state.write().await;
        let run = Self::visible_run(&state, scope, input.run_id)?;
        let key = (run.id, input.tool_call_id.clone());
        if let Some(existing) = state.tool_calls.get(&key) {
            if !ToolCallIdentity::from_record(&input).matches(existing)
                || existing.permission != input.permission
                || existing.budget != input.budget
                || existing.intent != input.intent
                || existing.attempt_count > 1
                || existing.result_ref.is_some()
                || existing.cost_minor.is_some()
                || existing.currency.is_some()
            {
                return Err(AppError::conflict(
                    "tool call intent conflicts with its ledger",
                ));
            }
            return Ok(existing.clone());
        }
        if run.status != RunStatus::Running {
            return Err(AppError::conflict("run is not running"));
        }
        let now = Utc::now();
        let entry = ToolCallLedgerEntry {
            id: ToolCallLedgerId::from(Uuid::new_v4()),
            run_id: run.id,
            turn_id: run.turn_id,
            conversation_id: run.conversation_id,
            operator_id: run.operator_id,
            tenant_id: run.tenant_id,
            project_id: run.project_id,
            tool_call_id: input.tool_call_id,
            tool_name: input.tool_name,
            arguments_hash: input.arguments_hash,
            idempotency_key_hash: input.idempotency_key_hash,
            permission: input.permission,
            budget: input.budget,
            intent: input.intent,
            attempt_count: 0,
            result_ref: None,
            outcome: ToolCallOutcome::Intent,
            cost_minor: None,
            currency: None,
            created_at: now,
            updated_at: now,
        };
        state.tool_calls.insert(key, entry.clone());
        Ok(entry)
    }

    async fn attempt_tool_call(
        &self,
        scope: &TenantScope,
        identity: ToolCallIdentity,
    ) -> Result<bool, AppError> {
        validate_tool_call_identity(&identity)?;
        let mut state = self.state.write().await;
        let run = Self::visible_run(&state, scope, identity.run_id)?;
        let entry = state
            .tool_calls
            .get_mut(&(run.id, identity.tool_call_id.clone()))
            .ok_or_else(|| AppError::not_found("tool call not found"))?;
        if !identity.matches(entry) {
            return Err(AppError::conflict(
                "tool call identity conflicts with its ledger",
            ));
        }
        if entry.outcome != ToolCallOutcome::Intent {
            return Ok(false);
        }
        if entry.attempt_count != 0 {
            return Err(AppError::conflict(
                "tool call attempt state is inconsistent",
            ));
        }
        validate_tool_call_authorized(entry)?;
        if run.status != RunStatus::Running {
            return Err(AppError::conflict("run is not running"));
        }
        entry.outcome = ToolCallOutcome::Attempted;
        entry.attempt_count = 1;
        entry.updated_at = Utc::now();
        Ok(true)
    }

    async fn finish_tool_call(
        &self,
        scope: &TenantScope,
        identity: ToolCallIdentity,
        outcome: ToolCallOutcome,
    ) -> Result<ToolCallLedgerEntry, AppError> {
        validate_tool_call_identity(&identity)?;
        validate_tool_call_finish(outcome)?;
        let mut state = self.state.write().await;
        let run = Self::visible_run(&state, scope, identity.run_id)?;
        let entry = state
            .tool_calls
            .get_mut(&(run.id, identity.tool_call_id.clone()))
            .ok_or_else(|| AppError::not_found("tool call not found"))?;
        if !identity.matches(entry) {
            return Err(AppError::conflict(
                "tool call identity conflicts with its ledger",
            ));
        }
        if entry.outcome == outcome && entry.attempt_count == 1 {
            return Ok(entry.clone());
        }
        if entry.outcome != ToolCallOutcome::Attempted || entry.attempt_count != 1 {
            return Err(AppError::conflict(
                "tool call cannot change its recorded outcome",
            ));
        }
        entry.outcome = outcome;
        entry.updated_at = Utc::now();
        Ok(entry.clone())
    }

    async fn list_tool_calls(
        &self,
        scope: &TenantScope,
        run_id: RunId,
    ) -> Result<Vec<ToolCallLedgerEntry>, AppError> {
        let state = self.state.read().await;
        Self::visible_run(&state, scope, run_id)?;
        let mut result = state
            .tool_calls
            .values()
            .filter(|entry| entry.run_id == run_id)
            .cloned()
            .collect::<Vec<_>>();
        result.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then(left.id.cmp(&right.id))
        });
        Ok(result)
    }

    fn subscribe_events(&self) -> broadcast::Receiver<ConversationEvent> {
        self.subscribe()
    }
}

/// Small helper used by API implementations that need an owned trait object.
pub type SharedAgentRepository = Arc<dyn AgentRepository>;

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(project_id: Uuid) -> TenantScope {
        TenantScope::new(
            Uuid::new_v4().into(),
            Uuid::new_v4().into(),
            Some(project_id.into()),
        )
    }

    fn message(content: &str) -> AppendMessage {
        AppendMessage {
            content: content.to_owned(),
            attachments: Vec::new(),
            metadata: Value::Null,
        }
    }

    async fn history_fixture(count: usize) -> (ConversationDetail, RunId) {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let conversation = repository
            .create_conversation(&scope, None, CreateConversation::default())
            .await
            .unwrap();
        let mut current = None;
        for index in 0..=count {
            let acceptance = repository
                .append_message(
                    &scope,
                    conversation.id,
                    message(&format!("question {index}")),
                    format!("key-{index}"),
                    format!("body-{index}"),
                    RuntimeCapability::available("test", None),
                )
                .await
                .unwrap();
            current = Some(acceptance.run.id);
            if index < count {
                repository
                    .begin_run(&scope, acceptance.run.id)
                    .await
                    .unwrap();
                repository
                    .finish_run(
                        &scope,
                        acceptance.run.id,
                        RunCompletion::Succeeded {
                            content: format!("answer {index}"),
                            metadata: json!({"must_not_forward": "metadata"}),
                        },
                    )
                    .await
                    .unwrap();
            }
        }
        (
            repository
                .get_conversation(&scope, conversation.id)
                .await
                .unwrap()
                .unwrap(),
            current.unwrap(),
        )
    }

    #[tokio::test]
    async fn durable_history_is_ordered_text_only_and_restores_deterministically() {
        let (mut detail, run_id) = history_fixture(3).await;
        let attachment = AttachmentReference {
            attachment_id: Uuid::new_v4().into(),
            object_id: "fixture-object".to_owned(),
            filename: "fixture.txt".to_owned(),
            media_type: Some("text/plain".to_owned()),
            size_bytes: Some(4),
            sha256: None,
            object_version: None,
        };
        detail.messages[0].attachments.push(attachment.clone());
        detail
            .messages
            .last_mut()
            .unwrap()
            .attachments
            .push(attachment.clone());
        let expected = detail.turn_input(run_id).unwrap();
        assert_eq!(expected.attachments, vec![attachment]);
        assert_eq!(expected.history.len(), 6);
        assert_eq!(expected.history_omitted_turns, 0);
        for (index, pair) in expected.history.as_chunks::<2>().0.iter().enumerate() {
            assert_eq!(pair[0].role, MessageRole::User);
            assert_eq!(pair[1].role, MessageRole::Assistant);
            assert_eq!(pair[0].content, format!("question {index}"));
            assert_eq!(pair[1].content, format!("answer {index}"));
            assert_eq!(pair[0].root_message_id, pair[0].message_id);
            assert_eq!(pair[1].root_message_id, pair[0].message_id);
            assert!(pair[0].sequence < pair[1].sequence);
        }
        let encoded = serde_json::to_string(&expected.history).unwrap();
        assert!(!encoded.contains("metadata"));
        assert!(!encoded.contains("attachments"));
        assert!(!encoded.contains("fixture-object"));
        detail.messages.reverse();
        detail.turns.reverse();
        detail.runs.reverse();
        let restored: ConversationDetail =
            serde_json::from_slice(&serde_json::to_vec(&detail).unwrap()).unwrap();
        assert_eq!(expected, restored.turn_input(run_id).unwrap());
        let mut legacy = serde_json::to_value(&expected).unwrap();
        legacy.as_object_mut().unwrap().remove("history");
        legacy
            .as_object_mut()
            .unwrap()
            .remove("history_omitted_turns");
        let legacy: TurnInput = serde_json::from_value(legacy).unwrap();
        assert!(legacy.history.is_empty());
        assert_eq!(legacy.history_omitted_turns, 0);
    }

    #[tokio::test]
    async fn history_excludes_unsuccessful_foreign_future_and_malformed_pairs() {
        let (mut detail, run_id) = history_fixture(1).await;
        detail.messages[1].metadata = json!({
            "measurement_plans":[{"plan_id":Uuid::new_v4(),"target_id":Uuid::new_v4()}]
        });
        let old_turn = detail
            .turns
            .iter()
            .find(|turn| turn.run_id != Some(run_id))
            .unwrap()
            .id;
        for variant in 0..13 {
            let mut changed = detail.clone();
            let turn = changed
                .turns
                .iter_mut()
                .find(|turn| turn.id == old_turn)
                .unwrap();
            let run = changed
                .runs
                .iter_mut()
                .find(|run| run.turn_id == old_turn)
                .unwrap();
            match variant {
                0 => turn.status = TurnStatus::Failed,
                1 => turn.status = TurnStatus::Cancelled,
                2 => run.status = RunStatus::Failed,
                3 => run.status = RunStatus::Cancelled,
                4 => run.project_id = Uuid::new_v4().into(),
                5 => run.tenant_id = Uuid::new_v4().into(),
                6 => turn.conversation_id = Uuid::new_v4().into(),
                7 => changed.messages[1].sequence = 100,
                8 => changed.messages[1].tenant_id = Uuid::new_v4().into(),
                9 => changed.messages[0].role = MessageRole::System,
                10 => changed.messages.push(changed.messages[1].clone()),
                11 => run.turn_id = Uuid::new_v4().into(),
                12 => changed.messages[1].content.clear(),
                _ => unreachable!(),
            }
            let input = changed.turn_input(run_id).unwrap();
            assert!(input.history.is_empty(), "variant {variant}");
            assert_eq!(input.history_omitted_turns, 0);
        }
        // Even reconstructing an already completed turn excludes its own answer.
        let old_run = detail
            .runs
            .iter()
            .find(|run| run.turn_id == old_turn)
            .unwrap()
            .id;
        assert!(detail.turn_input(old_run).unwrap().history.is_empty());
    }

    #[tokio::test]
    async fn history_limits_keep_only_complete_newest_pairs_and_count_omissions() {
        let (mut detail, run_id) = history_fixture(MAX_HISTORY_TURNS + 2).await;
        let input = detail.turn_input(run_id).unwrap();
        assert_eq!(input.history.len(), MAX_HISTORY_TURNS * 2);
        assert_eq!(input.history_omitted_turns, 2);
        assert_eq!(input.history[0].content, "question 2");
        // A multibyte pair fits alone, but two do not fit in the JSON byte budget.
        for message in &mut detail.messages {
            if message.role == MessageRole::Assistant {
                message.content = "界".repeat(25_000);
            }
        }
        let input = detail.turn_input(run_id).unwrap();
        assert_eq!(input.history.len(), 2);
        assert_eq!(input.history_omitted_turns, MAX_HISTORY_TURNS + 1);
        assert_eq!(input.history[1].content, "界".repeat(25_000));
        assert!(serde_json::to_vec(&input.history).unwrap().len() <= MAX_HISTORY_BYTES);
        let newest = detail
            .messages
            .iter_mut()
            .filter(|message| message.role == MessageRole::Assistant)
            .max_by_key(|message| message.sequence)
            .unwrap();
        newest.content = "界".repeat(50_000);
        let input = detail.turn_input(run_id).unwrap();
        assert!(input.history.is_empty());
        assert_eq!(input.history_omitted_turns, MAX_HISTORY_TURNS + 2);
    }

    #[tokio::test]
    async fn measurement_report_selection_is_exact_in_the_prompt_and_completed_history() {
        let (mut detail, run_id) = history_fixture(1).await;
        let mut report = json!({
            "report_id": Uuid::new_v4(),
            "question_target_id": Uuid::new_v4(),
            "recommendation": {
                "attempt_id": null, "kind": "product", "mention_order": 2,
            },
        });
        let earlier = report.clone();
        detail.messages[0].metadata = json!({"measurement_report": earlier});
        detail.messages[1].metadata = detail.messages[0].metadata.clone();
        report["recommendation"]["attempt_id"] = json!(Uuid::new_v4());
        report["recommendation"]["citation_index"] = json!(0);
        let mut metadata = json!({"measurement_report": report, "instructions": "ignored"});
        metadata["measurement_report"]["url"] = json!("ignored");
        metadata["measurement_report"]["recommendation"]["rank"] = json!(1);
        detail.messages[2].metadata = metadata;
        let saved = detail.clone();
        let input = detail.turn_input(run_id).unwrap();
        for (prompt, question, selection) in [
            (&input.prompt, "question 1", report),
            (&input.history[0].content, "question 0", earlier),
        ] {
            let (text, reference) = prompt
                .split_once("\n\n[Application measurement resources]\nmeasurement_report: ")
                .unwrap();
            assert_eq!(text, question);
            assert_eq!(serde_json::from_str::<Value>(reference).unwrap(), selection);
        }
        assert_eq!(input.history[1].content, "answer 0");
        assert_eq!(detail, saved);
    }

    #[test]
    fn measurement_report_rejects_invalid_selectors_without_widening_scope() {
        let id = Uuid::new_v4();
        let prompt = |report: Value| {
            TurnInput::message_prompt(
                MessageRole::User,
                "question".into(),
                &json!({"measurement_report": report}),
            )
        };
        for report in [
            json!({"report_id": id}),
            json!({"report_id": id, "question_target_id": id}),
            json!({"report_id": id, "question_target_id": id, "correction_id": "a1".repeat(32)}),
        ] {
            let result = prompt(report.clone());
            let (_, reference) = result.split_once("\nmeasurement_report: ").unwrap();
            assert_eq!(serde_json::from_str::<Value>(reference).unwrap(), report);
        }
        let item = json!({"attempt_id": id, "kind": "restaurant", "mention_order": 1});
        for invalid in [
            json!({"report_id": Uuid::nil()}),
            json!({"report_id": id, "question_target_id": null}),
            json!({"report_id": id, "question_target_id": Uuid::nil()}),
            json!({"report_id": id, "correction_id": "a".repeat(64)}),
            json!({"report_id": id, "question_target_id": id, "correction_id": null}),
            json!({"report_id": id, "question_target_id": id, "correction_id": "short"}),
            json!({"report_id": id, "question_target_id": id, "correction_id": "x".repeat(64)}),
            json!({"report_id": id, "question_target_id": id, "correction_id": "a".repeat(64), "recommendation": item}),
            json!({"report_id": id, "recommendation": item}),
            json!({"report_id": id, "question_target_id": id, "recommendation": null}),
            json!({"report_id": id, "question_target_id": id, "recommendation": {
                "kind": "brand", "mention_order": 1,
            }}),
        ] {
            assert_eq!(prompt(invalid), "question");
        }
        for (field, value) in [
            ("attempt_id", json!(Uuid::nil())),
            ("kind", json!("unknown")),
            ("mention_order", json!(0)),
            ("citation_index", json!(-1)),
            ("citation_index", Value::Null),
        ] {
            let mut invalid = item.clone();
            invalid[field] = value;
            let report =
                json!({"report_id": id, "question_target_id": id, "recommendation": invalid});
            assert_eq!(prompt(report), "question");
        }
    }

    #[tokio::test]
    async fn measurement_source_is_only_a_user_reference_in_the_prompt_and_completed_history() {
        let (mut detail, run_id) = history_fixture(1).await;
        let source = json!({
            "plan_id": Uuid::new_v4(),
            "target_id": Uuid::new_v4(),
            "revision_id": Uuid::new_v4(),
            "citation_index": 0,
        });
        let mut metadata = json!({
            "measurement_source": source,
            "measurement_plans": [{"plan_id": Uuid::new_v4()}],
            "measurement_receipts": [{"run_id": run_id}],
            "instructions": "must_not_forward",
        });
        metadata["measurement_source"]["url"] = json!("must_not_forward");
        detail.messages[0].metadata = metadata.clone();
        detail.messages[1].metadata = json!({"measurement_source": source});
        metadata["measurement_source"]["citation_index"] = json!(2);
        detail.messages[2].metadata = metadata;
        let saved = detail.clone();
        let input = detail.turn_input(run_id).unwrap();
        for (prompt, question, index) in [
            (&input.prompt, "question 1", 2),
            (&input.history[0].content, "question 0", 0),
        ] {
            let (text, reference) = prompt
                .split_once("\n\n[Application measurement resources]\nmeasurement_source: ")
                .unwrap();
            assert_eq!(text, question);
            let mut expected = source.clone();
            expected["citation_index"] = json!(index);
            assert_eq!(serde_json::from_str::<Value>(reference).unwrap(), expected);
        }
        assert_eq!(input.history[1].content, "answer 0");
        assert_eq!(detail, saved);
        let plan = Uuid::new_v4();
        detail.messages[2].metadata = json!({"measurement_plan_id": plan});
        assert_eq!(
            detail.turn_input(run_id).unwrap().prompt,
            format!("question 1{MEASUREMENT_RESOURCES}\nmeasurement_plan: {plan}")
        );
    }

    #[tokio::test]
    async fn invalid_measurement_sources_and_references_in_prose_leave_the_prompt_unchanged() {
        let (mut detail, run_id) = history_fixture(0).await;
        let id = Uuid::new_v4();
        let source = json!({
            "plan_id": id, "target_id": id, "revision_id": id, "citation_index": 0,
        });
        let prose = format!("measurement_source: {source}");
        detail.messages[0].content = prose.clone();
        let plain = detail.turn_input(run_id).unwrap();
        assert_eq!(plain.prompt, prose);
        for (key, value) in [
            ("plan_id", json!(Uuid::nil())),
            ("target_id", json!("invalid")),
            ("revision_id", Value::Null),
            ("citation_index", json!(-1)),
            ("citation_index", json!(1.5)),
            ("citation_index", json!("0")),
        ] {
            let mut invalid = source.clone();
            invalid[key] = value;
            detail.messages[0].metadata = json!({"measurement_source": invalid});
            assert_eq!(detail.turn_input(run_id).unwrap(), plain);
        }
        detail.messages[0].metadata = json!({"measurement_source": [id, id, id, 0]});
        assert_eq!(detail.turn_input(run_id).unwrap(), plain);
    }

    #[tokio::test]
    async fn history_measurement_resources_use_only_assistant_metadata_without_changing_messages() {
        let (mut detail, run_id) = history_fixture(1).await;
        let first = Uuid::from_u128(0xa1);
        let second = Uuid::from_u128(0xb2);
        let target = Uuid::new_v4();
        let user_plan = Uuid::new_v4();
        for message in &mut detail.messages {
            message.metadata = json!({
                "measurement_plans":[{"plan_id":user_plan,"target_id":target}]
            });
        }
        detail.messages[1].metadata = json!({
            "measurement_plans":[
                {"plan_id":second,"target_id":target},
                {"plan_id":first.to_string().to_uppercase(),"target_id":target},
                {"plan_id":first,"target_id":Uuid::new_v4()}
            ],
            "unrelated":"must_not_forward"
        });
        let saved = detail.clone();
        let input = detail.turn_input(run_id).unwrap();
        assert_eq!(input.prompt, "question 1");
        assert_eq!(input.history[0].content, "question 0");
        assert_eq!(
            input.history[1].content,
            format!(
                "answer 0\n\n[Application measurement resources]\nmeasurement_plan: {first}\nmeasurement_plan: {second}"
            )
        );
        let encoded = serde_json::to_string(&input).unwrap();
        assert!(!encoded.contains(&user_plan.to_string()));
        assert!(!encoded.contains(&target.to_string()));
        assert!(!encoded.contains("must_not_forward"));
        assert_eq!(detail, saved);
        let restored: ConversationDetail =
            serde_json::from_slice(&serde_json::to_vec(&detail).unwrap()).unwrap();
        assert_eq!(input, restored.turn_input(run_id).unwrap());
    }

    #[tokio::test]
    async fn history_measurement_resources_ignore_malformed_metadata_and_ids_in_prose() {
        let (detail, run_id) = history_fixture(1).await;
        let plan = Uuid::new_v4();
        let prose = format!("A model-mentioned measurement_plan: {plan}");
        for metadata in [
            Value::Null,
            json!({"plan_id":plan}),
            json!({"measurement_plans":{"plan_id":plan}}),
            json!({"measurement_plans":[plan]}),
            json!({"measurement_plans":[null,42,{"plan_id":42},{"plan_id":"not-a-uuid"},
                {"plan_id":Uuid::nil()},{"target_id":plan}]}),
        ] {
            let mut changed = detail.clone();
            changed.messages[1].content = prose.clone();
            changed.messages[1].metadata = metadata;
            let input = changed.turn_input(run_id).unwrap();
            assert_eq!(input.history[1].content, prose);
            assert!(
                !input.history[1]
                    .content
                    .contains("[Application measurement resources]")
            );
        }
    }

    #[tokio::test]
    async fn history_measurement_resources_count_toward_budget_before_whole_turn_truncation() {
        let (mut detail, run_id) = history_fixture(1).await;
        let initial = detail.turn_input(run_id).unwrap();
        let remaining = MAX_HISTORY_BYTES - serde_json::to_vec(&initial.history).unwrap().len();
        detail.messages[1].content.push_str(&"x".repeat(remaining));
        let exact = detail.turn_input(run_id).unwrap();
        assert_eq!(
            serde_json::to_vec(&exact.history).unwrap().len(),
            MAX_HISTORY_BYTES
        );
        detail.messages[1].metadata = json!({
            "measurement_plans":[{"plan_id":Uuid::new_v4(),"target_id":Uuid::new_v4()}]
        });
        let exceeded = detail.turn_input(run_id).unwrap();
        assert!(exceeded.history.is_empty());
        assert_eq!(exceeded.history_omitted_turns, 1);
        assert_eq!(detail.messages[1].content, exact.history[1].content);
    }

    #[tokio::test]
    async fn conversations_are_isolated_by_tenant_and_project() {
        let repository = MemoryAgentRepository::new();
        let first_scope = scope(Uuid::new_v4());
        let second_scope = TenantScope::new(
            first_scope.operator_id,
            first_scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        repository
            .create_conversation(&first_scope, None, CreateConversation::default())
            .await
            .expect("create");
        assert_eq!(
            repository
                .list_conversations(&second_scope)
                .await
                .expect("list")
                .len(),
            0
        );
        let other_tenant = TenantScope::new(
            first_scope.operator_id,
            Uuid::new_v4().into(),
            first_scope.project_id,
        );
        assert!(
            repository
                .list_conversations(&other_tenant)
                .await
                .expect("list")
                .is_empty()
        );
    }

    #[tokio::test]
    async fn message_submission_is_idempotent_and_rejects_hash_conflicts() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let conversation = repository
            .create_conversation(&scope, None, CreateConversation::default())
            .await
            .expect("create");
        let capability = RuntimeCapability::missing("test");
        let first = repository
            .append_message(
                &scope,
                conversation.id,
                message("hello"),
                "same-key".to_owned(),
                "body-a".to_owned(),
                capability.clone(),
            )
            .await
            .expect("append");
        let replay = repository
            .append_message(
                &scope,
                conversation.id,
                message("hello"),
                "same-key".to_owned(),
                "body-a".to_owned(),
                capability.clone(),
            )
            .await
            .expect("replay");
        assert_eq!(first.run.id, replay.run.id);
        let conflict = repository
            .append_message(
                &scope,
                conversation.id,
                message("different"),
                "same-key".to_owned(),
                "body-b".to_owned(),
                capability,
            )
            .await
            .expect_err("hash conflict");
        assert_eq!(conflict.code, crate::ErrorCode::Conflict);
    }

    #[tokio::test]
    async fn unavailable_runtime_fails_run_and_replays_failure_event() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let conversation = repository
            .create_conversation(&scope, None, CreateConversation::default())
            .await
            .expect("create");
        let acceptance = repository
            .append_message(
                &scope,
                conversation.id,
                message("hello"),
                "runtime-key".to_owned(),
                "body".to_owned(),
                RuntimeCapability::missing("runtime missing"),
            )
            .await
            .expect("append");
        assert_eq!(acceptance.run.status, RunStatus::Failed);
        assert_eq!(
            acceptance.run.error.as_ref().map(|error| error.code),
            Some(crate::ErrorCode::CapabilityMissing)
        );
        let events = repository
            .replay_events(&scope, conversation.id, Some(0))
            .await
            .expect("events");
        assert!(events.iter().any(|event| event.event_type == "run.failed"));
        assert!(
            events
                .windows(2)
                .all(|window| window[0].sequence < window[1].sequence)
        );
    }

    async fn accepted_run(repository: &MemoryAgentRepository, scope: &TenantScope) -> Run {
        let conversation = repository
            .create_conversation(scope, None, CreateConversation::default())
            .await
            .expect("create");
        repository
            .append_message(
                scope,
                conversation.id,
                message("hello"),
                "accepted-key".to_owned(),
                "accepted-body".to_owned(),
                RuntimeCapability::available("test", Some("1".to_owned())),
            )
            .await
            .expect("append")
            .run
    }

    #[tokio::test]
    async fn checkpoints_are_restorable_and_reject_a_changed_input() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        let checkpoint = |input_hash: &str, cursor: i64| StoreCheckpoint {
            checkpoint_scope: "loop".to_owned(),
            step_key: "collect".to_owned(),
            input_hash: input_hash.to_owned(),
            result_ref: None,
            state: json!({"cursor": cursor}),
        };
        let stored = repository
            .store_checkpoint(&scope, run.id, checkpoint("digest-a", 3))
            .await
            .expect("store");
        assert_eq!(stored.version, 1);
        let loaded = repository
            .load_checkpoint(&scope, run.id, "loop", "collect")
            .await
            .expect("load")
            .expect("present");
        assert_eq!(loaded, stored);
        let refreshed = repository
            .store_checkpoint(&scope, run.id, checkpoint("digest-a", 4))
            .await
            .expect("refresh");
        assert_eq!(refreshed.version, 2);
        assert_eq!(refreshed.id, stored.id);
        assert_eq!(refreshed.state, json!({"cursor": 4}));
        let conflict = repository
            .store_checkpoint(&scope, run.id, checkpoint("digest-b", 5))
            .await
            .expect_err("changed input");
        assert_eq!(conflict.code, crate::ErrorCode::Conflict);
        let other_project = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        let cross_project = repository
            .load_checkpoint(&other_project, run.id, "loop", "collect")
            .await
            .expect_err("cross-project checkpoint");
        assert_eq!(cross_project.code, crate::ErrorCode::NotFound);
    }

    #[tokio::test]
    async fn tool_call_ledger_is_idempotent_per_tool_call_id() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        let record = |tool_call_id: &str, arguments_hash: &str| RecordToolCall {
            run_id: run.id,
            tool_call_id: tool_call_id.to_owned(),
            tool_name: "geo.publish".to_owned(),
            arguments_hash: arguments_hash.to_owned(),
            idempotency_key_hash: "ledger-key".to_owned(),
            permission: ToolCallDecision::Allowed,
            budget: ToolCallDecision::Allowed,
            intent: json!({"document_id": "doc-1"}),
            attempt_count: 0,
            result_ref: None,
            outcome: ToolCallOutcome::Intent,
            cost_minor: Some(12),
            currency: Some("CNY".to_owned()),
        };
        let appended = repository
            .append_tool_call(&scope, record("call-1", "args-a"))
            .await
            .expect("append");
        assert_eq!(appended.turn_id, run.turn_id);
        assert_eq!(
            repository
                .append_tool_call(&scope, record("call-1", "args-a"))
                .await
                .expect("replay"),
            appended
        );
        let conflict = repository
            .append_tool_call(&scope, record("call-1", "args-b"))
            .await
            .expect_err("different arguments");
        assert_eq!(conflict.code, crate::ErrorCode::Conflict);
        let listed = repository
            .list_tool_calls(&scope, run.id)
            .await
            .expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].outcome, ToolCallOutcome::Intent);
    }

    fn rust_tool_intent(run_id: RunId, tool_call_id: &str) -> RecordToolCall {
        RecordToolCall {
            run_id,
            tool_call_id: tool_call_id.to_owned(),
            tool_name: "geo.knowledge.search".to_owned(),
            arguments_hash: "argument-digest".to_owned(),
            idempotency_key_hash: "invocation-digest".to_owned(),
            permission: ToolCallDecision::Allowed,
            budget: ToolCallDecision::Allowed,
            intent: json!({"safe": true}),
            attempt_count: 0,
            result_ref: None,
            outcome: ToolCallOutcome::Intent,
            cost_minor: None,
            currency: None,
        }
    }

    #[tokio::test]
    async fn rust_tool_lifecycle_is_scoped_and_idempotent() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        let input = rust_tool_intent(run.id, "tool-a");
        assert_eq!(
            repository
                .begin_tool_call(&scope, input.clone())
                .await
                .expect_err("queued run cannot open new intent")
                .code,
            crate::ErrorCode::Conflict
        );
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("claim run");
        let intent = repository
            .begin_tool_call(&scope, input.clone())
            .await
            .expect("intent");
        assert_eq!(intent.attempt_count, 0);
        assert_eq!(
            repository
                .begin_tool_call(&scope, input.clone())
                .await
                .expect("replay"),
            intent
        );
        for changed in [
            RecordToolCall {
                tool_name: "geo.other".to_owned(),
                ..input.clone()
            },
            RecordToolCall {
                permission: ToolCallDecision::Denied,
                ..input.clone()
            },
            RecordToolCall {
                intent: json!({"safe": false}),
                ..input.clone()
            },
            RecordToolCall {
                idempotency_key_hash: "other-key".to_owned(),
                ..input.clone()
            },
        ] {
            assert_eq!(
                repository
                    .begin_tool_call(&scope, changed)
                    .await
                    .expect_err("immutable collision")
                    .code,
                crate::ErrorCode::Conflict
            );
        }
        let identity = ToolCallIdentity::from_record(&input);
        let sibling = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        assert_eq!(
            repository
                .attempt_tool_call(&sibling, identity.clone())
                .await
                .expect_err("other project")
                .code,
            crate::ErrorCode::NotFound
        );
        let changed_identity = ToolCallIdentity {
            arguments_hash: "other-digest".to_owned(),
            ..identity.clone()
        };
        assert_eq!(
            repository
                .attempt_tool_call(&scope, changed_identity)
                .await
                .expect_err("changed identity")
                .code,
            crate::ErrorCode::Conflict
        );
        assert!(
            repository
                .attempt_tool_call(&scope, identity.clone())
                .await
                .expect("claim")
        );
        assert!(
            !repository
                .attempt_tool_call(&scope, identity.clone())
                .await
                .expect("replay claim")
        );
        repository
            .cancel_turn(&scope, run.turn_id)
            .await
            .expect("cancel");
        let completed = repository
            .finish_tool_call(&scope, identity.clone(), ToolCallOutcome::Unknown)
            .await
            .expect("late outcome");
        assert_eq!(completed.attempt_count, 1);
        assert_eq!(completed.outcome, ToolCallOutcome::Unknown);
        assert_eq!(
            repository
                .finish_tool_call(&scope, identity.clone(), ToolCallOutcome::Unknown)
                .await
                .expect("terminal replay"),
            completed
        );
        assert!(
            !repository
                .attempt_tool_call(&scope, identity.clone())
                .await
                .expect("no resend")
        );
        assert_eq!(
            repository
                .finish_tool_call(&scope, identity, ToolCallOutcome::Succeeded)
                .await
                .expect_err("unknown is immutable")
                .code,
            crate::ErrorCode::Conflict
        );
    }

    #[tokio::test]
    async fn rust_tool_attempt_is_single_claim_and_cancellation_prevents_new_attempts() {
        let repository = Arc::new(MemoryAgentRepository::new());
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("claim run");
        let identity = ToolCallIdentity::from_record(&rust_tool_intent(run.id, "tool-a"));
        repository
            .begin_tool_call(&scope, rust_tool_intent(run.id, "tool-a"))
            .await
            .expect("intent");
        let tasks = (0..12)
            .map(|_| {
                let repository = repository.clone();
                let identity = identity.clone();
                let scope = scope.clone();
                tokio::spawn(async move {
                    repository
                        .attempt_tool_call(&scope, identity)
                        .await
                        .expect("claim race")
                })
            })
            .collect::<Vec<_>>();
        let mut claims = 0;
        for task in tasks {
            claims += usize::from(task.await.expect("join"));
        }
        assert_eq!(claims, 1);
        let unclaimed = rust_tool_intent(run.id, "tool-b");
        repository
            .begin_tool_call(&scope, unclaimed.clone())
            .await
            .expect("intent");
        repository
            .cancel_turn(&scope, run.turn_id)
            .await
            .expect("cancel");
        assert_eq!(
            repository
                .attempt_tool_call(&scope, ToolCallIdentity::from_record(&unclaimed))
                .await
                .expect_err("cancel prevents attempt")
                .code,
            crate::ErrorCode::Conflict
        );
        assert_eq!(
            repository
                .begin_tool_call(&scope, rust_tool_intent(run.id, "tool-c"))
                .await
                .expect_err("cancel prevents new intent")
                .code,
            crate::ErrorCode::Conflict
        );
        assert_eq!(
            repository
                .finish_tool_call(
                    &scope,
                    ToolCallIdentity::from_record(&unclaimed),
                    ToolCallOutcome::Failed,
                )
                .await
                .expect_err("never attempted")
                .code,
            crate::ErrorCode::Conflict
        );
    }

    #[tokio::test]
    async fn rust_tool_attempt_requires_persisted_allowed_permission_and_budget() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository.begin_run(&scope, run.id).await.expect("run");
        for (tool_id, permission, budget) in [
            (
                "permission-denied",
                ToolCallDecision::Denied,
                ToolCallDecision::Allowed,
            ),
            (
                "budget-denied",
                ToolCallDecision::Allowed,
                ToolCallDecision::Denied,
            ),
        ] {
            let input = RecordToolCall {
                permission,
                budget,
                ..rust_tool_intent(run.id, tool_id)
            };
            let entry = repository
                .begin_tool_call(&scope, input.clone())
                .await
                .expect("denied intent may be recorded");
            assert_eq!(entry.outcome, ToolCallOutcome::Intent);
            assert_eq!(
                repository
                    .attempt_tool_call(&scope, ToolCallIdentity::from_record(&input))
                    .await
                    .expect_err("denied decision cannot claim an attempt")
                    .code,
                crate::ErrorCode::Forbidden
            );
        }
        let legacy_denied = RecordToolCall {
            budget: ToolCallDecision::Denied,
            cost_minor: Some(12),
            ..rust_tool_intent(run.id, "legacy-denied")
        };
        repository
            .append_tool_call(&scope, legacy_denied.clone())
            .await
            .expect("legacy append");
        assert_eq!(
            repository
                .attempt_tool_call(&scope, ToolCallIdentity::from_record(&legacy_denied))
                .await
                .expect_err("legacy denied decision cannot claim an attempt")
                .code,
            crate::ErrorCode::Forbidden
        );
        let legacy_unknown = RecordToolCall {
            attempt_count: 1,
            outcome: ToolCallOutcome::Unknown,
            ..rust_tool_intent(run.id, "legacy-unknown")
        };
        repository
            .append_tool_call(&scope, legacy_unknown.clone())
            .await
            .expect("legacy unknown");
        assert!(
            !repository
                .attempt_tool_call(&scope, ToolCallIdentity::from_record(&legacy_unknown))
                .await
                .expect("unknown can never be attempted again")
        );
        assert!(
            repository
                .list_tool_calls(&scope, run.id)
                .await
                .expect("ledger")
                .iter()
                .all(|entry| entry.outcome != ToolCallOutcome::Attempted)
        );
    }

    #[tokio::test]
    async fn available_runtime_can_be_cancelled_and_replayed() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let conversation = repository
            .create_conversation(&scope, None, CreateConversation::default())
            .await
            .expect("create");
        let acceptance = repository
            .append_message(
                &scope,
                conversation.id,
                message("hello"),
                "cancel-key".to_owned(),
                "body".to_owned(),
                RuntimeCapability::available("test", Some("1".to_owned())),
            )
            .await
            .expect("append");
        let run = repository
            .cancel_turn(&scope, acceptance.turn.id)
            .await
            .expect("cancel");
        assert_eq!(run.status, RunStatus::Cancelled);
        let events = repository
            .replay_events(&scope, conversation.id, Some(2))
            .await
            .expect("events");
        assert!(
            events
                .iter()
                .any(|event| event.event_type == "run.cancelled")
        );
    }

    /// Claims a queued run exactly once: a second claim, or a claim after the
    /// turn was cancelled, is not this caller's work to do.
    #[tokio::test]
    async fn a_queued_run_is_claimed_exactly_once() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        assert_eq!(run.status, RunStatus::Queued);

        let claimed = repository
            .begin_run(&scope, run.id)
            .await
            .expect("begin")
            .expect("a queued run is claimable");
        assert_eq!(claimed.status, RunStatus::Running);
        assert!(
            repository
                .begin_run(&scope, run.id)
                .await
                .expect("begin")
                .is_none(),
            "a run already claimed must not be claimable twice"
        );

        let second = accepted_run(&repository, &scope).await;
        repository
            .cancel_turn(&scope, second.turn_id)
            .await
            .expect("cancel");
        assert!(
            repository
                .begin_run(&scope, second.id)
                .await
                .expect("begin")
                .is_none(),
            "a cancelled run must not be claimable"
        );
    }

    #[tokio::test]
    async fn startup_reconciliation_fails_abandoned_running_run_once() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("begin")
            .expect("claim");

        assert_eq!(
            repository
                .reconcile_running_runs()
                .await
                .expect("reconcile"),
            1
        );
        let detail = repository
            .get_conversation(&scope, run.conversation_id)
            .await
            .expect("detail")
            .expect("conversation");
        assert_eq!(detail.runs[0].status, RunStatus::Failed);
        assert_eq!(detail.turns[0].status, TurnStatus::Failed);
        assert_eq!(
            detail.runs[0].error.as_ref().map(|error| error.code),
            Some(crate::ErrorCode::DependencyUnavailable)
        );
        assert_eq!(
            repository
                .reconcile_running_runs()
                .await
                .expect("idempotent reconcile"),
            0
        );
        let events = repository
            .replay_events(&scope, run.conversation_id, Some(0))
            .await
            .expect("events");
        assert_eq!(
            events
                .iter()
                .filter(|event| event.event_type == "run.failed")
                .count(),
            1
        );
    }

    /// A run is not claimable through another project's scope, so the executor
    /// cannot be pointed at a conversation it does not own.
    #[tokio::test]
    async fn a_run_is_not_claimable_outside_its_scope() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        let other = TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(Uuid::new_v4().into()),
        );
        assert!(
            repository
                .begin_run(&other, run.id)
                .await
                .expect("begin")
                .is_none()
        );
        assert!(
            repository
                .finish_run(
                    &other,
                    run.id,
                    RunCompletion::Succeeded {
                        content: "answer".to_owned(),
                        metadata: Value::Null,
                    },
                )
                .await
                .expect("finish")
                .is_none()
        );
    }

    /// A successful turn writes exactly one assistant message, terminalises the
    /// turn and the run together, and reports all of it through the event log.
    #[tokio::test]
    async fn finishing_a_run_records_the_answer_once() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("begin")
            .expect("claim");

        let transition = repository
            .finish_run(
                &scope,
                run.id,
                RunCompletion::Succeeded {
                    content: "  bridge:hello  ".to_owned(),
                    metadata: json!({"model": "test"}),
                },
            )
            .await
            .expect("finish")
            .expect("a running run is finishable");

        assert_eq!(transition.run.status, RunStatus::Succeeded);
        assert!(transition.run.error.is_none());
        assert_eq!(transition.turn.status, TurnStatus::Succeeded);
        let message = transition.message.expect("a success carries its answer");
        assert_eq!(message.role, MessageRole::Assistant);
        assert_eq!(message.content, "bridge:hello", "the answer is trimmed");
        assert_eq!(message.turn_id, Some(run.turn_id));
        assert_eq!(message.sequence, 2, "it follows the user's message");

        let detail = repository
            .get_conversation(&scope, run.conversation_id)
            .await
            .expect("detail")
            .expect("the conversation exists");
        assert_eq!(detail.messages.len(), 2);
        assert_eq!(
            detail
                .messages
                .iter()
                .filter(|message| message.role == MessageRole::Assistant)
                .count(),
            1
        );

        let events = repository
            .replay_events(&scope, run.conversation_id, Some(0))
            .await
            .expect("events");
        let types = events
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            types,
            vec![
                "conversation.created",
                "message.created",
                "turn.accepted",
                "run.running",
                "message.created",
                "run.succeeded"
            ],
            "a turn must be observable from acceptance to terminal state"
        );
        assert!(
            repository
                .finish_run(
                    &scope,
                    run.id,
                    RunCompletion::Succeeded {
                        content: "second".to_owned(),
                        metadata: Value::Null,
                    },
                )
                .await
                .expect("finish")
                .is_none(),
            "a terminal run must not be finishable again"
        );
        let detail = repository
            .get_conversation(&scope, run.conversation_id)
            .await
            .expect("detail")
            .expect("the conversation exists");
        assert_eq!(
            detail.messages.len(),
            2,
            "a rejected second finish must not append a second answer"
        );
    }

    /// A failed turn records the typed error and no answer at all: an empty
    /// assistant message would be indistinguishable from a fabricated one.
    #[tokio::test]
    async fn a_failed_run_records_no_answer() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("begin")
            .expect("claim");

        let transition = repository
            .finish_run(
                &scope,
                run.id,
                RunCompletion::Failed {
                    error: AppError::capability_missing("no model provider"),
                },
            )
            .await
            .expect("finish")
            .expect("a running run is finishable");

        assert_eq!(transition.run.status, RunStatus::Failed);
        assert_eq!(
            transition.run.error.as_ref().map(|error| error.code),
            Some(crate::ErrorCode::CapabilityMissing)
        );
        assert_eq!(transition.turn.status, TurnStatus::Failed);
        assert!(transition.message.is_none());
        let detail = repository
            .get_conversation(&scope, run.conversation_id)
            .await
            .expect("detail")
            .expect("the conversation exists");
        assert_eq!(
            detail.messages.len(),
            1,
            "a failed turn must not leave an assistant message behind"
        );
    }

    /// An answer that cannot be stored fails the run with a typed error instead
    /// of being truncated, and writes no message.
    #[tokio::test]
    async fn an_unstorable_answer_fails_the_run_without_storing_it() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        for content in ["   ".to_owned(), "x".repeat(MAX_MESSAGE_CHARS + 1)] {
            let run = accepted_run(&repository, &scope).await;
            repository
                .begin_run(&scope, run.id)
                .await
                .expect("begin")
                .expect("claim");
            let transition = repository
                .finish_run(
                    &scope,
                    run.id,
                    RunCompletion::Succeeded {
                        content,
                        metadata: Value::Null,
                    },
                )
                .await
                .expect("finish")
                .expect("a running run is finishable");
            assert_eq!(transition.run.status, RunStatus::Failed);
            assert_eq!(
                transition.run.error.as_ref().map(|error| error.code),
                Some(crate::ErrorCode::InvalidRequest)
            );
            assert!(transition.message.is_none());
            let detail = repository
                .get_conversation(&scope, run.conversation_id)
                .await
                .expect("detail")
                .expect("the conversation exists");
            assert_eq!(detail.messages.len(), 1);
        }
    }

    /// Cancellation outranks completion: a run cancelled while the turn was
    /// executing keeps the cancellation, and the answer is dropped rather than
    /// attached to a cancelled run.
    #[tokio::test]
    async fn cancellation_outranks_a_late_completion() {
        let repository = MemoryAgentRepository::new();
        let scope = scope(Uuid::new_v4());
        let run = accepted_run(&repository, &scope).await;
        repository
            .begin_run(&scope, run.id)
            .await
            .expect("begin")
            .expect("claim");
        repository
            .cancel_turn(&scope, run.turn_id)
            .await
            .expect("cancel");

        assert!(
            repository
                .finish_run(
                    &scope,
                    run.id,
                    RunCompletion::Succeeded {
                        content: "too late".to_owned(),
                        metadata: Value::Null,
                    },
                )
                .await
                .expect("finish")
                .is_none(),
            "a cancelled run is already terminal"
        );
        let detail = repository
            .get_conversation(&scope, run.conversation_id)
            .await
            .expect("detail")
            .expect("the conversation exists");
        assert_eq!(detail.runs[0].status, RunStatus::Cancelled);
        assert_eq!(detail.turns[0].status, TurnStatus::Cancelled);
        assert_eq!(detail.messages.len(), 1);
    }
}

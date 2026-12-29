//! The embedded JavaScript runtime as an application capability.
//!
//! The API process never executes tenant JavaScript inline: an isolate is not
//! `Send`, so it is created, driven and dropped on one worker thread.  What the
//! process holds instead is this seam — the approved bundle and the
//! [`HostOps`] implementation — and [`AgentRuntime::run_turn`] is what the run
//! executor calls to run one turn.
//!
//! That worker thread runs a current-thread runtime of its own, and the
//! capability work is handed back to the application runtime: the engine's op
//! driver only survives the former, and a connection pool only survives the
//! latter.  [`HostBridge::new`] carries the reasoning for both halves.
//!
//! Three rules are enforced here rather than documented and hoped for:
//!
//! - An unconfigured runtime reports `capability_missing`.  It never reports
//!   itself available, and the API therefore records a failed run instead of a
//!   fabricated answer.
//! - The capability an op reaches is the one the scope names.  The scope is
//!   taken from the run, and no request payload can widen it.
//! - A bundle that produces no answer produces a failed run.  The only result
//!   channel is the bundle's own completion event; a turn that returned without
//!   reporting one is an error, never an empty answer.

use std::fmt;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use geo_domain::{
    AgentRepository, AgentRuntime, AppError, AttachmentReference, ChannelOutcomeStatus,
    DistributionManifest, DistributionTarget, DocumentManifestItemState, DocumentManifestState,
    ErrorCode, ImportItem, ImportStatus, KnowledgeImportProgress, KnowledgeRepository,
    RUNTIME_NOT_CONFIGURED, RecordToolCall, RuntimeCapability, SourceKind, TenantScope,
    ToolCallDecision, TurnInput, TurnReport,
};
use geo_worker::{
    ChannelDiscoverRequest, ChannelDiscoveryPage, ChannelExecutionResult, ChannelManifestPage,
    ChannelManifestReadRequest, ChannelPlanReceipt, ChannelPlanRequest,
    ChannelPublicationLookupObservation, ChannelPublicationLookupSummary,
    ChannelTargetExecuteRequest, ContentDistributeReadRequest, ContentDistributeRef,
    ContentDistributeRequest, DistributionManifestRef, DistributionReadRequest,
    DistributionResumeRequest, DistributionStartRequest, DistributionTargetRef,
    DistributionTargetsPage, DistributionTargetsReadRequest, HOST_BUNDLE, HOST_MAIN_MODULE,
    HOST_OPS_VERSION, HostBridge, HostOp, HostOpBudgets, HostOpError, HostOpErrorCode, HostOps,
    HostRuntime, ManifestCoverage, ManifestItem, ManifestKind, ManifestPage, ManifestPlanningState,
    ManifestReadRequest, MeasureRequest, MeasureSample, MeasurementOptionsRequest,
    MeasurementOptionsResult, MeasurementPeriodListKind, MeasurementPlanCreateRequest,
    MeasurementPlanReadRequest, MeasurementPlanReceipt, MeasurementPlanStatus, ModelCompletion,
    ModelCompletionRequest, PublishReceipt, PublishRequest, QuestionDiscoverRequest,
    QuestionDiscoveryPage, QuestionReviseRequest, QuestionWriteReceipt, ReportGetRequest,
    ReportKind, ReportPreviewRequest, ReportPreviewResult, ReportReduceRequest, ReportResult,
    TURN_COMPLETION_TOPIC, ToolCallIdentity, ToolCallOutcome, ToolCallRecorder, WorkerError,
};
use serde_json::{Value, json};

use crate::channel_tools::ChannelToolService;
use crate::provider_bridge::SharedModelProvider;
use crate::questions_tools::QuestionToolService;
use crate::{AppState, preview_cycle_report, reduce_cycle_report};

/// The bundle and capabilities one production runtime is assembled from.
///
/// The entry specifier is configuration rather than a constant so that this
/// crate never names a particular bundle's module path: swapping in the
/// approved MemeLoop bundle is a change of value, not of layering.
#[derive(Clone)]
struct Configured {
    bundle: &'static [(&'static str, &'static str)],
    entry: &'static str,
    capabilities: Arc<dyn HostOps>,
    tool_call_repository: Option<Arc<dyn AgentRepository>>,
    v8_heap_limit_bytes: usize,
    budgets: HostOpBudgets,
}

/// The wall-clock ceiling for one turn.
///
/// Deliberately an outer net rather than the primary control: every host op
/// already carries its own budget, and that is what bounds legitimate work.
/// This only has to stop a script that spins in JavaScript and never reaches an
/// op, so it sits above the op budgets rather than guessing at a "reasonable"
/// turn length and tearing down real work.
const TURN_DEADLINE: Duration = Duration::from_secs(600);

/// A Rust-hosted JavaScript runtime, or the explicit absence of one.
///
/// A runtime whose bundle or provider bridge is not approved must not accept
/// runs it cannot execute, so the absence is a value rather than a flag: there
/// is no environment variable that can turn a configured runtime on.
pub struct EmbeddedAgentRuntime {
    configured: Option<Configured>,
}

impl EmbeddedAgentRuntime {
    /// The default hard V8 heap cap for one isolated turn.
    ///
    /// This is deliberately well below a typical process memory limit: each
    /// active run owns an isolate, and host work is budgeted independently.
    pub const DEFAULT_V8_HEAP_LIMIT_BYTES: usize = 64 * 1024 * 1024;

    /// The smallest heap that has room for the approved runtime bootstrap and
    /// a useful turn.  Smaller values risk turning configuration errors into
    /// startup failures before user code can run.
    pub const MIN_V8_HEAP_LIMIT_BYTES: usize = 16 * 1024 * 1024;

    /// The explicit absence of a runtime.
    ///
    /// This is what the application assembles until an approved bundle and a
    /// provider bridge exist: every accepted run is durably failed with
    /// `capability_missing`, and no answer is fabricated.
    pub fn unconfigured() -> Self {
        Self { configured: None }
    }

    /// A runtime over the crate's reference bundle and the given capabilities.
    ///
    /// The reference bundle declares the host-op surface and does not run a
    /// turn; the embedding host calls its `main` once per turn.  An approved
    /// MemeLoop bundle replaces it via [`Self::with_bundle`].
    ///
    /// The caller vouches that the capability set is complete.  Reporting
    /// `available` is a claim the UI acts on, so a bundle or bridge that is only
    /// partly wired must be assembled as [`Self::unconfigured`] instead: a run
    /// is then refused up front rather than accepted and failed op by op.
    pub fn configured(capabilities: Arc<dyn HostOps>) -> Self {
        Self::with_bundle(HOST_BUNDLE, HOST_MAIN_MODULE, capabilities)
    }

    /// A reference-bundle runtime with an explicit, validated V8 heap cap.
    ///
    /// Use this at application assembly when a deployment needs a tighter
    /// per-turn envelope than [`Self::DEFAULT_V8_HEAP_LIMIT_BYTES`].  The cap
    /// is finite for every configured runtime; `0` and values too small to
    /// initialise the approved runtime are rejected rather than silently
    /// disabling the bound.
    pub fn configured_with_heap_limit(
        capabilities: Arc<dyn HostOps>,
        v8_heap_limit_bytes: usize,
    ) -> Result<Self, WorkerError> {
        Self::with_bundle_and_heap_limit(
            HOST_BUNDLE,
            HOST_MAIN_MODULE,
            capabilities,
            v8_heap_limit_bytes,
        )
    }

    /// A runtime over an explicit, approved bundle and its entry module.
    pub fn with_bundle(
        bundle: &'static [(&'static str, &'static str)],
        entry: &'static str,
        capabilities: Arc<dyn HostOps>,
    ) -> Self {
        Self::with_bundle_with_validated_heap_limit(
            bundle,
            entry,
            capabilities,
            Self::DEFAULT_V8_HEAP_LIMIT_BYTES,
        )
    }

    /// A runtime over an explicit, approved bundle and a validated V8 heap
    /// cap.
    ///
    /// The near-heap guard is installed for every run this constructor creates,
    /// so approaching the cap terminates the isolate and reports a recoverable
    /// failure instead of aborting the API process.
    pub fn with_bundle_and_heap_limit(
        bundle: &'static [(&'static str, &'static str)],
        entry: &'static str,
        capabilities: Arc<dyn HostOps>,
        v8_heap_limit_bytes: usize,
    ) -> Result<Self, WorkerError> {
        Self::validate_v8_heap_limit(v8_heap_limit_bytes)?;
        Ok(Self::with_bundle_with_validated_heap_limit(
            bundle,
            entry,
            capabilities,
            v8_heap_limit_bytes,
        ))
    }

    fn with_bundle_with_validated_heap_limit(
        bundle: &'static [(&'static str, &'static str)],
        entry: &'static str,
        capabilities: Arc<dyn HostOps>,
        v8_heap_limit_bytes: usize,
    ) -> Self {
        Self {
            configured: Some(Configured {
                bundle,
                entry,
                capabilities,
                tool_call_repository: None,
                v8_heap_limit_bytes,
                budgets: HostOpBudgets::default(),
            }),
        }
    }

    /// Attach the scoped repository that records actual Rust host invocations.
    ///
    /// Install this on every application-assembled runtime. The direct `start`
    /// seam and legacy isolated test bundles remain untracked, but can never
    /// manufacture persisted calls from their JavaScript completion payload.
    /// Only `run_turn` binds the trusted accepted run ID to the recorder.
    pub fn with_tool_call_repository(mut self, repository: Arc<dyn AgentRepository>) -> Self {
        if let Some(configured) = self.configured.as_mut() {
            configured.tool_call_repository = Some(repository);
        }
        self
    }

    /// Match the model capability's configured deadline without changing the
    /// overall turn ceiling or any other tool's call count and timeout.
    pub fn with_model_timeout(mut self, timeout: Duration) -> Result<Self, WorkerError> {
        crate::provider_bridge::provider_deadline(timeout)
            .map_err(|_| WorkerError::new("configuration", "invalid model timeout"))?;
        let timeout_ms = u64::try_from(timeout.as_millis())
            .ok()
            .filter(|timeout_ms| *timeout_ms > 0)
            .ok_or_else(|| WorkerError::new("configuration", "invalid model timeout"))?;
        if let Some(configured) = self.configured.as_mut() {
            let mut limits = configured.budgets.limits(HostOp::ModelComplete);
            limits.timeout_ms = timeout_ms;
            configured.budgets = configured
                .budgets
                .with_limits(HostOp::ModelComplete, limits);
        }
        Ok(self)
    }

    fn validate_v8_heap_limit(v8_heap_limit_bytes: usize) -> Result<(), WorkerError> {
        if v8_heap_limit_bytes < Self::MIN_V8_HEAP_LIMIT_BYTES {
            return Err(WorkerError::new(
                "configuration",
                format!(
                    "V8 heap limit must be at least {} bytes",
                    Self::MIN_V8_HEAP_LIMIT_BYTES
                ),
            ));
        }
        Ok(())
    }

    pub fn is_configured(&self) -> bool {
        self.configured.is_some()
    }

    /// The versioned op surface a configured runtime registers, so an operator
    /// can tell which capability set a run was accepted against.
    pub fn op_surface() -> Vec<String> {
        HostRuntime::op_surface()
    }

    /// Starts one isolated run authorised for `scope`, driven by the caller.
    ///
    /// Refuses an unconfigured runtime before creating an isolate.
    ///
    /// The returned isolate is `!Send` and is meant to be driven on the
    /// current-thread runtime the caller is already inside, so capability work
    /// is bound to that same runtime.  [`Self::run`] does not use this: it
    /// drives the isolate on a current-thread runtime of its own while the
    /// capabilities stay on the application's.
    pub fn start(
        &self,
        scope: &TenantScope,
        budgets: HostOpBudgets,
    ) -> Result<HostRuntime, WorkerError> {
        let Some(configured) = self.configured.as_ref() else {
            return Err(WorkerError::new("runtime", RUNTIME_NOT_CONFIGURED));
        };
        let bridge = HostBridge::new(
            Arc::clone(&configured.capabilities),
            scope.clone(),
            tokio::runtime::Handle::current(),
        )
        .with_budgets(budgets);
        Self::new_host_runtime(configured.bundle, bridge, configured.v8_heap_limit_bytes)
    }

    /// Builds a V8-capped production isolate and installs its guard before the
    /// approved bundle can evaluate or call `main`.
    ///
    /// `HostRuntime::new` only evaluates its fixed Rust-owned error bootstrap;
    /// no approved bundle module or tenant-controlled turn data has executed
    /// until this returns.  Keeping creation and guard installation in one
    /// helper prevents the direct [`Self::start`] seam and the threaded
    /// production path from drifting apart.
    fn new_host_runtime(
        bundle: &[(&str, &str)],
        bridge: HostBridge,
        v8_heap_limit_bytes: usize,
    ) -> Result<HostRuntime, WorkerError> {
        let mut runtime = HostRuntime::new(bundle, bridge, Some(v8_heap_limit_bytes))?;
        runtime.install_heap_limit_guard(Arc::new(AtomicBool::new(false)));
        Ok(runtime)
    }
}

impl Default for EmbeddedAgentRuntime {
    fn default() -> Self {
        Self::unconfigured()
    }
}

impl fmt::Debug for EmbeddedAgentRuntime {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("EmbeddedAgentRuntime")
            .field("configured", &self.is_configured())
            .field("ops", &HostRuntime::op_surface())
            .finish_non_exhaustive()
    }
}

impl EmbeddedAgentRuntime {
    /// Runs one turn on its own thread and reports what the bundle produced.
    async fn run(
        &self,
        scope: &TenantScope,
        input: TurnInput,
        cancellation: Arc<AtomicBool>,
    ) -> Result<TurnReport, AppError> {
        let Some(configured) = self.configured.as_ref() else {
            return Err(AppError::capability_missing(RUNTIME_NOT_CONFIGURED));
        };
        let argument = turn_argument(&input);
        let bundle = configured.bundle;
        let entry = configured.entry;
        let capabilities = Arc::clone(&configured.capabilities);
        let tool_call_repository = configured.tool_call_repository.clone();
        let run_id = input.run_id;
        let v8_heap_limit_bytes = configured.v8_heap_limit_bytes;
        let budgets = configured.budgets;
        let run_scope = scope.clone();
        let attachments = input.attachments.clone();
        let worker_cancellation = Arc::clone(&cancellation);
        if cancellation.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::Conflict, "run was cancelled"));
        }
        // The isolate is `!Send`, so it is built, driven and dropped inside one
        // blocking task — and on a current-thread runtime of its own, because
        // that is the only flavor the engine's op driver can be driven on.  The
        // capability work is moved back onto the application runtime instead,
        // so the repository pools stay where they were built.  See
        // [`HostBridge::new`] for why both halves are load-bearing.
        let application = tokio::runtime::Handle::current();
        let finished = tokio::task::spawn_blocking(move || {
            let engine = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|error| {
                    WorkerError::new("runtime", format!("an isolate thread was refused: {error}"))
                })?;
            engine.block_on(async {
                let mut bridge = HostBridge::new(capabilities, run_scope.clone(), application)
                    .with_attachments(attachments)
                    .with_cancellation(Arc::clone(&worker_cancellation))
                    .with_budgets(budgets);
                if let Some(repository) = tool_call_repository {
                    bridge = bridge.with_recorder(
                        run_id,
                        Arc::new(RepositoryToolCallRecorder {
                            repository,
                            scope: run_scope,
                            run_id,
                        }),
                    );
                }
                let mut runtime = Self::new_host_runtime(bundle, bridge, v8_heap_limit_bytes)?;
                let isolate_handle = runtime.thread_safe_handle();
                let (stop, stopped) = std::sync::mpsc::channel();
                let watch_cancel = Arc::clone(&worker_cancellation);
                let watcher = std::thread::spawn(move || {
                    while !watch_cancel.load(Ordering::SeqCst) {
                        if !matches!(
                            stopped.recv_timeout(Duration::from_millis(5)),
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                        ) {
                            return;
                        }
                    }
                    isolate_handle.terminate_execution();
                });
                // The isolate can be in a synchronous JS loop, so a Tokio
                // timer alone cannot interrupt it. For suspended promises the
                // select also wakes the current-thread event loop promptly.
                let called = tokio::select! {
                    result = runtime.call_main(entry, &argument, TURN_DEADLINE) => result,
                    () = wait_for_cancel(Arc::clone(&worker_cancellation)) => {
                        Err(WorkerError::new("cancelled", "run was cancelled"))
                    }
                };
                let _ = stop.send(());
                let _ = watcher.join();
                called?;
                if worker_cancellation.load(Ordering::SeqCst) {
                    return Err(WorkerError::new("cancelled", "run was cancelled"));
                }
                Ok::<_, WorkerError>(runtime.host_state())
            })
        })
        // A detached task would leave a panicked run `running` forever, which
        // is the same defect one state later.
        .await
        .map_err(|error| {
            AppError::new(
                ErrorCode::Internal,
                format!("the turn task did not finish: {error}"),
            )
        })?;
        let state = finished.map_err(turn_failure)?;
        if cancellation.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::Conflict, "run was cancelled"));
        }
        let completed = state
            .events
            .iter()
            .rev()
            .find(|event| event.topic == TURN_COMPLETION_TOPIC)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::Internal,
                    format!(
                        "the turn returned without reporting `{TURN_COMPLETION_TOPIC}`, so it produced no answer"
                    ),
                )
            })?;
        let payload: Value = serde_json::from_str(&completed.payload).map_err(|error| {
            AppError::new(
                ErrorCode::Internal,
                format!("the turn's reported result is not readable: {error}"),
            )
        })?;
        let content = payload
            .get("answer")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::Internal,
                    "the turn's reported result carries no answer".to_owned(),
                )
            })?
            .to_owned();
        Ok(TurnReport {
            content,
            metadata: payload,
        })
    }
}

/// Per-turn ledger adapter. Scope and run ownership come from the repository
/// input, never the script. The worker supplies a digest of the actual parsed
/// host request, and only an allowlisted op name is eligible for recording.
struct RepositoryToolCallRecorder {
    repository: Arc<dyn AgentRepository>,
    scope: TenantScope,
    run_id: geo_domain::RunId,
}

impl RepositoryToolCallRecorder {
    fn op(&self, identity: &ToolCallIdentity) -> Result<HostOp, HostOpError> {
        let op = HostOp::ALL
            .iter()
            .copied()
            .find(|op| op.name() == identity.tool_name)
            .ok_or_else(|| {
                HostOpError::invalid_request(HostOp::ModelComplete, "unknown ledger host op")
            })?;
        if identity.run_id != self.run_id {
            return Err(HostOpError::invalid_request(
                op,
                "ledger run binding does not match",
            ));
        }
        Ok(op)
    }
}

/// Do not echo a repository error into JavaScript: it may contain SQL, scoped
/// identifiers, or provider data. Preserve only the error class needed to stop
/// dispatch, while the repository remains authoritative for the actual state.
fn ledger_error(op: HostOp, error: AppError) -> HostOpError {
    match error.code {
        ErrorCode::NotFound => HostOpError::not_found(op, "host invocation run unavailable"),
        ErrorCode::InvalidRequest => {
            HostOpError::invalid_request(op, "host invocation ledger rejected the request")
        }
        ErrorCode::Forbidden | ErrorCode::Unauthorized => {
            HostOpError::denied(op, "host invocation scope denied")
        }
        ErrorCode::Conflict => {
            HostOpError::idempotency_conflict(op, "host invocation cannot be claimed")
        }
        _ => HostOpError::failed(op, "host invocation ledger unavailable"),
    }
}

#[async_trait]
impl ToolCallRecorder for RepositoryToolCallRecorder {
    async fn begin(&self, identity: &ToolCallIdentity) -> Result<bool, HostOpError> {
        let op = self.op(identity)?;
        self.repository
            .begin_tool_call(
                &self.scope,
                RecordToolCall {
                    run_id: self.run_id,
                    tool_call_id: identity.tool_call_id.clone(),
                    tool_name: op.name().to_owned(),
                    arguments_hash: identity.arguments_hash.clone(),
                    idempotency_key_hash: identity.idempotency_key_hash.clone(),
                    permission: ToolCallDecision::Allowed,
                    budget: ToolCallDecision::Allowed,
                    // An op label is Rust-defined, not copied from prompts,
                    // requests, sessions, environment, or JS metadata.
                    intent: json!({"kind": "host_op"}),
                    attempt_count: 0,
                    result_ref: None,
                    outcome: ToolCallOutcome::Intent,
                    cost_minor: None,
                    currency: None,
                },
            )
            .await
            .map_err(|error| ledger_error(op, error))?;
        // begin is idempotent; the atomic attempt claim is the sole permission
        // to actually invoke the capability, including for repeated intents.
        Ok(true)
    }

    async fn attempt(&self, identity: &ToolCallIdentity) -> Result<bool, HostOpError> {
        let op = self.op(identity)?;
        self.repository
            .attempt_tool_call(&self.scope, identity.clone())
            .await
            .map_err(|error| ledger_error(op, error))
    }

    async fn finish(
        &self,
        identity: &ToolCallIdentity,
        outcome: ToolCallOutcome,
    ) -> Result<(), HostOpError> {
        let op = self.op(identity)?;
        self.repository
            .finish_tool_call(&self.scope, identity.clone(), outcome)
            .await
            .map_err(|error| ledger_error(op, error))?;
        Ok(())
    }
}

#[async_trait]
impl AgentRuntime for EmbeddedAgentRuntime {
    async fn capability(&self) -> RuntimeCapability {
        match self.configured {
            Some(_) => RuntimeCapability::available("deno_core", Some(HOST_OPS_VERSION.to_owned())),
            None => RuntimeCapability::missing(RUNTIME_NOT_CONFIGURED),
        }
    }

    async fn run_turn(
        &self,
        scope: &TenantScope,
        input: TurnInput,
    ) -> Result<TurnReport, AppError> {
        self.run(scope, input, Arc::new(AtomicBool::new(false)))
            .await
    }

    async fn run_turn_with_cancellation(
        &self,
        scope: &TenantScope,
        input: TurnInput,
        cancellation: Arc<AtomicBool>,
    ) -> Result<TurnReport, AppError> {
        self.run(scope, input, cancellation).await
    }
}

async fn wait_for_cancel(cancellation: Arc<AtomicBool>) {
    while !cancellation.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The single argument a turn is called with.
///
/// Deliberately explicit rather than an echo of the request: this is the
/// contract with the bundle, so naming it here is what makes it testable.  A
/// later turn may carry a retrieval query distinct from the prompt, which is
/// why the two are separate now rather than one field under two names.
fn turn_argument(input: &TurnInput) -> String {
    json!({
        "prompt": input.prompt,
        "query": input.prompt,
        "run_id": input.run_id,
        "turn_id": input.turn_id,
        "conversation_id": input.conversation_id,
        "message_id": input.message_id,
        "attachments": input.attachments,
        "history": input.history,
        "history_omitted_turns": input.history_omitted_turns,
    })
    .to_string()
}

/// Maps a worker failure onto a typed application error.
///
/// A capability gap must not arrive as an opaque 500-class failure.  A host op
/// reports failure by throwing the registered `GeoHostOpError` whose message is
/// the structured error the bridge produced, so the class survives to here and
/// does not have to be inferred from prose.  Only a failure of the *call* can
/// carry one: loading and evaluating a module never reaches an op.
fn turn_failure(error: WorkerError) -> AppError {
    if error.stage == "call"
        && let Some(code) = reported_host_op_code(&error.message)
    {
        return AppError::new(error_code_for_host_op(code), error.to_string());
    }
    AppError::new(ErrorCode::Internal, error.to_string())
}

/// Recovers the declared host-op failure class from an exception's message.
///
/// The payload is located inside the message rather than assumed to be the
/// whole of it, because the engine prefixes what it throws with the exception's
/// class name.
fn reported_host_op_code(message: &str) -> Option<HostOpErrorCode> {
    let start = message.find('{')?;
    let end = message.rfind('}')?;
    let payload: Value = serde_json::from_str(message.get(start..=end)?).ok()?;
    let code = payload.get("code")?.as_str()?;
    serde_json::from_value(Value::String(code.to_owned())).ok()
}

/// The application class for a declared host-op failure.
///
/// Exhaustive on purpose: a new op failure class has to be placed here
/// deliberately rather than defaulting into whatever the wildcard happened to
/// be.
fn error_code_for_host_op(code: HostOpErrorCode) -> ErrorCode {
    match code {
        HostOpErrorCode::CapabilityMissing => ErrorCode::CapabilityMissing,
        HostOpErrorCode::Denied => ErrorCode::Forbidden,
        HostOpErrorCode::NotFound => ErrorCode::NotFound,
        HostOpErrorCode::InvalidRequest => ErrorCode::InvalidRequest,
        HostOpErrorCode::IdempotencyConflict | HostOpErrorCode::Conflict => ErrorCode::Conflict,
        // Operational rather than a programming error: the run's own budget or
        // deadline ran out, or the bridge could not produce a trustworthy
        // result for an effect that may have happened.
        HostOpErrorCode::BudgetExceeded
        | HostOpErrorCode::DeadlineExceeded
        | HostOpErrorCode::UnknownResult => ErrorCode::DependencyUnavailable,
        // The op was cancelled under a run that is no longer running, so this
        // completion no longer applies.
        HostOpErrorCode::Cancelled => ErrorCode::Conflict,
        HostOpErrorCode::Failed | HostOpErrorCode::Internal => ErrorCode::Internal,
    }
}

/// The product capabilities behind the host ops, as this process provides them.
///
/// Only the ops the process can actually honour are implemented.  The rest
/// return a typed `capability_missing`: an empty result a loop could mistake for
/// a complete one is never an acceptable stand-in for a capability that is
/// absent.
///
/// This set is deliberately incomplete while distribution iteration, publishing
/// and measurement are unbuilt, so an assembly over it alone is not
/// [`EmbeddedAgentRuntime::configured`].
pub struct RepositoryHostOps {
    knowledge: Arc<dyn KnowledgeRepository>,
    model_provider: Option<SharedModelProvider>,
    report_state: Option<AppState>,
    channel_service: Option<Arc<dyn ChannelToolService>>,
    question_service: Option<Arc<dyn QuestionToolService>>,
    content_state: Option<AppState>,
    serp_state: Option<AppState>,
}

impl AppState {
    async fn get_agent_report(
        &self,
        scope: &TenantScope,
        request: ReportGetRequest,
    ) -> Result<ReportResult, AppError> {
        request.validate().map_err(AppError::invalid_request)?;
        if request.kind == ReportKind::MeasurementPeriod {
            if request.list {
                let items = self
                    .report_repository()
                    .list_measurement_periods(scope, None)
                    .await?
                    .into_iter()
                    .map(Into::into)
                    .collect();
                return Ok(ReportResult::MeasurementPeriodList {
                    kind: MeasurementPeriodListKind::MeasurementPeriodList,
                    items,
                });
            }
            let report = if let Some(id) = request.report_id {
                self.report_repository()
                    .get_measurement_period(scope, id)
                    .await?
            } else {
                self.report_repository()
                    .list_measurement_periods(scope, None)
                    .await?
                    .into_iter()
                    .next()
                    .ok_or_else(|| {
                        AppError::not_found("no measurement report exists for this project")
                    })?
            };
            let mut projection =
                geo_worker::MeasurementPeriodReportProjection::from_selected_report(
                    report,
                    request.question_target_id,
                )
                .map_err(AppError::invalid_request)?;
            let visible: std::collections::HashSet<_> = projection
                .report
                .samples
                .iter()
                .map(|sample| sample.target_id)
                .collect();
            let mut assessments = self
                .report_repository()
                .list_correction_assessments(scope, None, projection.report.report_id)
                .await?;
            assessments.retain(|row| visible.contains(&row.assessment.key.retest_target_id));
            if let Some(id) = request.correction_id {
                assessments.retain(|row| {
                    row.correction.id == id
                        && Some(row.assessment.key.retest_target_id) == request.question_target_id
                });
                projection.saved_corrections = Some(vec![]);
            } else {
                let mut corrections = self
                    .report_repository()
                    .list_measurement_corrections(scope, projection.report.report_id)
                    .await?;
                corrections.retain(|task| visible.contains(&task.target_id));
                projection.saved_corrections = Some(corrections);
            }
            projection.saved_assessments = Some(assessments);
            return Ok(ReportResult::MeasurementPeriod(Box::new(projection)));
        }
        if let Some(id) = request.report_id {
            self.report_repository()
                .get(scope, id)
                .await
                .map(|report| ReportResult::Cycle(Box::new(report)))
        } else {
            let project_id = scope
                .project_id
                .ok_or_else(|| AppError::forbidden("project scope required"))?;
            self.report_repository()
                .list(scope, project_id)
                .await?
                .into_iter()
                .next()
                .ok_or_else(|| AppError::not_found("no report exists for this project"))
                .map(|report| ReportResult::Cycle(Box::new(report)))
        }
    }

    async fn preview_agent_report(
        &self,
        scope: &TenantScope,
        request: ReportPreviewRequest,
        now: DateTime<Utc>,
    ) -> Result<ReportPreviewResult, AppError> {
        request.validate().map_err(AppError::invalid_request)?;
        if request.kind == ReportKind::MeasurementPeriod {
            let preview = crate::preview_project_measurements(
                self,
                scope,
                request.window,
                request.question_set,
                now,
            )
            .await?;
            return Ok(ReportPreviewResult::MeasurementPeriod(Box::new(
                preview.into(),
            )));
        }
        let cycle_id = if let Some(id) = request.cycle_id {
            id
        } else {
            let project_id = scope
                .project_id
                .ok_or_else(|| AppError::forbidden("project scope required"))?;
            self.project_repository()
                .get(scope, project_id)
                .await?
                .ok_or_else(|| AppError::not_found("project not found"))?
                .current_cycle_id
                .ok_or_else(|| AppError::not_found("current cycle not found"))?
        };
        preview_cycle_report(self, scope, cycle_id, now)
            .await
            .map(|preview| ReportPreviewResult::Cycle(Box::new(preview)))
    }

    async fn reduce_agent_report(
        &self,
        scope: &TenantScope,
        request: ReportReduceRequest,
        now: DateTime<Utc>,
    ) -> Result<ReportResult, AppError> {
        request.validate().map_err(AppError::invalid_request)?;
        if request.kind == ReportKind::MeasurementPeriod {
            let window = request
                .window
                .expect("validated explicit measurement report window");
            let report = crate::save_project_measurement_report(
                self,
                scope,
                crate::MeasurementPeriodRequest {
                    start_at: window.start_at,
                    end_at: window.end_at,
                    report_timezone: window.report_timezone,
                    correction_of: request.correction_of,
                    question_set: request.question_set,
                },
                now,
            )
            .await?;
            return Ok(ReportResult::MeasurementPeriod(Box::new(report.into())));
        }
        let cycle_id = if let Some(id) = request.cycle_id {
            id
        } else {
            let project_id = scope
                .project_id
                .ok_or_else(|| AppError::forbidden("project scope required"))?;
            self.project_repository()
                .get(scope, project_id)
                .await?
                .ok_or_else(|| AppError::not_found("project not found"))?
                .current_cycle_id
                .ok_or_else(|| AppError::not_found("current cycle not found"))?
        };
        reduce_cycle_report(self, scope, cycle_id, request.correction_of, now)
            .await
            .map(|report| ReportResult::Cycle(Box::new(report)))
    }
}

impl RepositoryHostOps {
    /// The ops that read product state, over the repositories the API process
    /// already holds.
    pub fn new(knowledge: Arc<dyn KnowledgeRepository>) -> Self {
        Self {
            knowledge,
            model_provider: None,
            report_state: None,
            channel_service: None,
            question_service: None,
            content_state: None,
            serp_state: None,
        }
    }

    /// Attaches the provider capability while keeping its endpoint and token
    /// implementation outside worker requests and persisted state.
    pub fn with_model_provider(mut self, provider: SharedModelProvider) -> Self {
        self.model_provider = Some(provider);
        self
    }

    /// Grants report reads/reduction through the same scoped API service as
    /// HTTP. A runtime without this adapter returns `capability_missing`.
    pub fn with_report_state(mut self, state: AppState) -> Self {
        self.report_state = Some(state);
        self
    }

    fn reports(&self, op: HostOp) -> Result<&AppState, HostOpError> {
        self.report_state
            .as_ref()
            .ok_or_else(|| HostOpError::capability_missing(op, "report service is not configured"))
    }

    /// Attaches project-scoped channel discovery, planning, frozen reads and
    /// one-shot target execution. The absent adapter fails explicitly.
    pub fn with_channels(mut self, state: AppState) -> Self {
        self.serp_state = Some(state.clone());
        self.question_service = Some(Arc::new(state.clone()));
        self.channel_service = Some(Arc::new(state));
        self
    }

    pub fn with_serp_state(mut self, state: AppState) -> Self {
        self.serp_state = Some(state);
        self
    }

    fn serp_service(&self, op: HostOp) -> Result<&crate::SerpService, HostOpError> {
        self.serp_state
            .as_ref()
            .and_then(AppState::serp_service)
            .ok_or_else(|| HostOpError::capability_missing(op, "search service is not configured"))
    }

    /// Question tools share the project-scoped HTTP question services. Use
    /// this when channels are not attached to this host.
    pub fn with_questions(mut self, state: AppState) -> Self {
        self.question_service = Some(Arc::new(state));
        self
    }

    pub fn with_content(mut self, state: AppState) -> Self {
        self.content_state = Some(state);
        self
    }

    fn content_state(&self, op: HostOp) -> Result<&AppState, HostOpError> {
        self.content_state.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "content capabilities are not configured")
        })
    }
}

fn distribution_ref(manifest: DistributionManifest) -> DistributionManifestRef {
    DistributionManifestRef {
        manifest_id: manifest.manifest_id,
        cycle_id: manifest.cycle_id,
        revision: manifest.revision,
        document_manifest_id: manifest.document_manifest_id,
        content_execution_id: manifest.content_execution_id,
        content_handoff_id: manifest.content_handoff_id,
        expected_count: manifest.expected_count,
        expansion_cursor: manifest.expansion_cursor,
        complete: manifest.complete,
    }
}

fn content_distribute_ref(request: geo_domain::ContentDistributionRequest) -> ContentDistributeRef {
    ContentDistributeRef {
        request_id: request.request_id,
        content_asset_id: request.content_asset_id,
        content_revision_id: request.content_revision_id,
        account_id: request.account_id,
        platform_id: request.platform_id,
        placement_slot: request.placement_slot,
        format: request.format,
        status: "accepted".to_owned(),
        publication_intent_id: request.publication_intent_id,
        materialization_deferral: request.materialization_deferral,
        channel_target_id: None,
        attempt_id: None,
        outcome: None,
        fixture: None,
        public_url: None,
    }
}

fn distribution_target_ref(target: DistributionTarget) -> DistributionTargetRef {
    DistributionTargetRef {
        target_id: target.target_id,
        ordinal: target.ordinal,
        document_item_id: target.document_item_id,
        content_revision_id: target.content_revision_id,
        platform_id: target.platform_id,
        variant_id: target.variant_id,
        publication_intent_id: target.publication_intent_id,
        status: target.status,
        reason: target.reason,
        original_channel_target_id: None,
        publication_lookup: None,
    }
}

async fn distribution_lookup_summary(
    state: &AppState,
    scope: &TenantScope,
    channel_target_id: uuid::Uuid,
) -> Result<Option<ChannelPublicationLookupSummary>, AppError> {
    let view = match state
        .channel_job_repository()
        .get_target(scope, channel_target_id)
        .await
    {
        Ok(view) => view,
        // An outbox command need not have been projected into a channel job
        // yet. A missing target is not evidence of a missing publication.
        Err(error) if error.code == ErrorCode::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let Some(attempt) = view.attempts.last() else {
        return Ok(None);
    };
    if !view.target.input.is_publication()
        || !attempt
            .outcome
            .as_ref()
            .is_none_or(|outcome| outcome.status == ChannelOutcomeStatus::Unknown)
    {
        return Ok(None);
    }
    let read =
        crate::publication_lookup::read_publication_lookup(state, scope, channel_target_id, None)
            .await?;
    let Some(job) = read.job else {
        return Ok(None);
    };
    Ok(Some(ChannelPublicationLookupSummary {
        query_count: u32::try_from(job.query_count)
            .map_err(|_| AppError::invalid_request("invalid lookup query count"))?,
        next_due_at: job.next_due_at,
        in_progress: job.in_progress,
        last_error_code: job.last_error_code.map(str::to_owned),
        latest_observation: read.observations.first().map(|observation| {
            ChannelPublicationLookupObservation {
                finding: observation.finding,
                observed_at: observation.observed_at,
                received_at: observation.received_at,
            }
        }),
    }))
}

async fn current_distribution_cycle(
    state: &AppState,
    scope: &TenantScope,
) -> Result<uuid::Uuid, AppError> {
    let project_id = scope
        .project_id
        .ok_or_else(|| AppError::forbidden("project scope required"))?;
    state
        .project_repository()
        .get_current_cycle(scope, project_id)
        .await?
        .map(|cycle| cycle.cycle_id)
        .ok_or_else(|| AppError::not_found("current cycle not found"))
}

async fn scoped_distribution_manifest(
    state: &AppState,
    scope: &TenantScope,
    manifest_id: uuid::Uuid,
) -> Result<DistributionManifest, AppError> {
    let project_id = scope
        .project_id
        .ok_or_else(|| AppError::forbidden("project scope required"))?;
    let manifest = state.distribution_service().get(scope, manifest_id).await?;
    if manifest.project_id != project_id {
        return Err(AppError::not_found("distribution manifest not found"));
    }
    state
        .project_repository()
        .get_report_cycle(scope, project_id, manifest.cycle_id)
        .await?
        .ok_or_else(|| AppError::not_found("cycle not found"))?;
    Ok(manifest)
}

impl fmt::Debug for RepositoryHostOps {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RepositoryHostOps")
            .finish_non_exhaustive()
    }
}

/// Maps a domain failure onto the stable host-op vocabulary, so a loop branches
/// on the same classes it would get from any other bridge.
fn worker_error(op: HostOp, error: AppError) -> HostOpError {
    match error.code {
        ErrorCode::CapabilityMissing => HostOpError::capability_missing(op, error.message),
        ErrorCode::NotFound => HostOpError::not_found(op, error.message),
        ErrorCode::InvalidRequest => HostOpError::invalid_request(op, error.message),
        ErrorCode::Forbidden | ErrorCode::Unauthorized => HostOpError::denied(op, error.message),
        _ => HostOpError::failed(op, error.message),
    }
}

fn single_article_error(op: HostOp, error: AppError) -> HostOpError {
    if error.code == ErrorCode::Conflict {
        if error.message == "idempotency key reused for another request" {
            HostOpError::idempotency_conflict(op, error.message)
        } else {
            HostOpError::conflict(op, error.message)
        }
    } else {
        worker_error(op, error)
    }
}

fn content_create_error(error: AppError) -> HostOpError {
    let op = HostOp::ContentCreate;
    if error.code == ErrorCode::Conflict {
        HostOpError::conflict(op, error.message)
    } else {
        worker_error(op, error)
    }
}

fn serp_tool_measurement(
    scope: &TenantScope,
    measurement: &geo_domain::SerpMeasurement,
) -> Result<geo_worker::SerpToolMeasurement, HostOpError> {
    measurement
        .validate(scope)
        .map_err(|error| worker_error(HostOp::SerpRead, error))?;
    let purpose = measurement
        .question_binding
        .as_ref()
        .map(|binding| binding.purpose);
    let details_available =
        purpose.is_none_or(|purpose| purpose == geo_domain::QuestionPurpose::Optimization);
    let project_id = scope
        .project_id
        .ok_or_else(|| HostOpError::invalid_request(HostOp::SerpRead, "project scope required"))?;
    Ok(geo_worker::SerpToolMeasurement {
        measurement_id: measurement.measurement_id,
        state: measurement.state,
        source_key: measurement.source_key.clone(),
        scheduled_at: measurement.scheduled_at,
        question_purpose: purpose,
        details_available,
        query: details_available.then(|| measurement.protocol.query.clone()),
        href: format!(
            "/app/{}/{project_id}/measurement?tab=search",
            scope.tenant_id
        ),
    })
}

fn serp_tool_observation(
    measurement: &geo_domain::SerpMeasurement,
    observation: &geo_domain::SerpObservation,
) -> Result<geo_worker::SerpToolObservation, HostOpError> {
    observation
        .validate(measurement)
        .map_err(|error| worker_error(HostOp::SerpRead, error))?;
    let allowed = measurement
        .question_binding
        .as_ref()
        .is_none_or(|binding| binding.purpose == geo_domain::QuestionPurpose::Optimization);
    let results: Vec<_> = if allowed {
        observation
            .results
            .iter()
            .take(10)
            .map(|result| geo_worker::SerpToolRank {
                kind: result.kind,
                url: result
                    .normalized_url
                    .clone()
                    .filter(|url| url.len() <= 2048),
                title: result
                    .title
                    .as_ref()
                    .map(|title| title.chars().take(256).collect()),
                organic_rank: result.organic_rank,
                absolute_position: result.absolute_position,
            })
            .collect()
    } else {
        vec![]
    };
    Ok(geo_worker::SerpToolObservation {
        observation_id: observation.observation_id,
        evidence_id: observation.raw_evidence_id,
        status: observation.status,
        coverage: observation.coverage.clone(),
        received_at: observation.received_at,
        analyzed_at: observation.analyzed_at,
        target_match: if allowed {
            Some(
                observation
                    .target_match(measurement)
                    .map_err(|error| worker_error(HostOp::SerpRead, error))?,
            )
        } else {
            None
        },
        omitted_results: observation.results.len() - results.len(),
        results,
    })
}

#[async_trait]
impl HostOps for RepositoryHostOps {
    async fn serp_create(
        &self,
        scope: &TenantScope,
        request: geo_worker::SerpCreateRequest,
    ) -> Result<geo_worker::SerpCreateReceipt, HostOpError> {
        let op = HostOp::SerpCreate;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.serp_service(op)?;
        let source_key = match request.source_key {
            Some(key) => key,
            None => {
                let choices = service
                    .capabilities(scope)
                    .await
                    .map_err(|error| worker_error(op, error))?;
                if choices.len() != 1 {
                    return Err(HostOpError::capability_missing(
                        op,
                        "read search capabilities and select one configured source",
                    ));
                }
                choices
                    .into_iter()
                    .next()
                    .expect("one configured source")
                    .source_key
            }
        };
        let measurement = service
            .accept(
                scope,
                crate::AcceptSerpMeasurement {
                    idempotency_key: request.idempotency_key,
                    source_key,
                    query: request.query,
                    target: request.target,
                    question_reference: request.question_reference,
                    scheduled_at: request.scheduled_at,
                },
            )
            .await
            .map_err(|error| worker_error(op, error))?;
        Ok(geo_worker::SerpCreateReceipt {
            measurement: serp_tool_measurement(scope, &measurement)?,
        })
    }

    async fn serp_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::SerpReadRequest,
    ) -> Result<geo_worker::SerpReadResult, HostOpError> {
        let op = HostOp::SerpRead;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.serp_service(op)?;
        let limit = request.limit.unwrap_or(5) as usize;
        let mut result = geo_worker::SerpReadResult {
            mode: request.mode,
            server_time: Utc::now(),
            capabilities: vec![],
            measurements: vec![],
            observations: vec![],
            evidence: vec![],
            next_after: None,
        };
        match request.mode {
            geo_worker::SerpReadMode::Capabilities => {
                result.capabilities = service
                    .capabilities(scope)
                    .await
                    .map_err(|error| worker_error(op, error))?
                    .into_iter()
                    .map(|source| geo_worker::SerpToolCapability {
                        source_key: source.source_key,
                        engine: "google".into(),
                        country: source.protocol_defaults.country,
                        city: source.protocol_defaults.city,
                        language: source.protocol_defaults.language,
                        requested_depth: source.protocol_defaults.requested_depth,
                    })
                    .collect();
                if result.capabilities.len() > 32 {
                    return Err(HostOpError::invalid_request(
                        op,
                        "search source selection exceeds tool capacity",
                    ));
                }
            }
            geo_worker::SerpReadMode::History => {
                let page = service
                    .list(scope, request.after, limit)
                    .await
                    .map_err(|error| worker_error(op, error))?;
                result.next_after = page.next_after;
                result.measurements = page
                    .items
                    .iter()
                    .map(|measurement| serp_tool_measurement(scope, measurement))
                    .collect::<Result<_, _>>()?;
            }
            geo_worker::SerpReadMode::Detail => {
                let page = service
                    .detail(
                        scope,
                        request.measurement_id.expect("validated"),
                        request.after,
                        limit,
                    )
                    .await
                    .map_err(|error| worker_error(op, error))?;
                result.next_after = page.next_after;
                result
                    .measurements
                    .push(serp_tool_measurement(scope, &page.measurement)?);
                result.observations = page
                    .observations
                    .iter()
                    .map(|observation| serp_tool_observation(&page.measurement, observation))
                    .collect::<Result<_, _>>()?;
            }
            geo_worker::SerpReadMode::Sources => {
                let id = request.measurement_id.expect("validated");
                let detail = service
                    .detail(scope, id, None, 1)
                    .await
                    .map_err(|error| worker_error(op, error))?;
                result
                    .measurements
                    .push(serp_tool_measurement(scope, &detail.measurement)?);
                let page = service
                    .sources(scope, id, request.after, limit)
                    .await
                    .map_err(|error| worker_error(op, error))?;
                result.next_after = page.next_after;
                result.evidence = page
                    .items
                    .into_iter()
                    .map(|source| geo_worker::SerpToolEvidence {
                        evidence_id: source.evidence_id,
                        captured_at: source.captured_at,
                        stored_at: source.stored_at,
                        body_bytes: source.body_bytes,
                        body_complete: source.body_complete,
                    })
                    .collect();
            }
        }
        Ok(result)
    }

    async fn serp_reparse(
        &self,
        scope: &TenantScope,
        request: geo_worker::SerpReparseRequest,
    ) -> Result<geo_worker::SerpReparseReceipt, HostOpError> {
        let op = HostOp::SerpReparse;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.serp_service(op)?;
        let detail = service
            .detail(scope, request.measurement_id, None, 1)
            .await
            .map_err(|error| worker_error(op, error))?;
        let observation = service
            .reparse(
                scope,
                request.measurement_id,
                crate::ReparseSerpSource {
                    evidence_id: request.evidence_id,
                    idempotency_key: request.idempotency_key,
                },
            )
            .await
            .map_err(|error| worker_error(op, error))?;
        Ok(geo_worker::SerpReparseReceipt {
            measurement: serp_tool_measurement(scope, &detail.measurement)?,
            observation: serp_tool_observation(&detail.measurement, &observation)?,
        })
    }
    async fn source_recommendations(
        &self,
        scope: &TenantScope,
        request: geo_worker::SourceRecommendationsRequest,
    ) -> Result<geo_domain::SourceChannelRecommendationPage, HostOpError> {
        let op = HostOp::SourceRecommendations;
        crate::source_channel_recommendations::read(
            self.content_state(op)?,
            scope,
            request.after,
            request.limit,
            geo_domain::RecommendationAudience::Optimization,
        )
        .await
        .map_err(|error| worker_error(op, error))
    }

    async fn project_current(
        &self,
        scope: &TenantScope,
        _request: geo_worker::ProjectCurrentRequest,
    ) -> Result<geo_worker::ProjectCurrentResult, HostOpError> {
        let op = HostOp::ProjectCurrent;
        crate::project_tools::current(self.content_state(op)?, scope)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn project_revise(
        &self,
        scope: &TenantScope,
        request: geo_worker::ProjectReviseRequest,
    ) -> Result<geo_worker::ProjectCurrentResult, HostOpError> {
        let op = HostOp::ProjectRevise;
        crate::project_tools::revise(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn project_estimate(
        &self,
        scope: &TenantScope,
        _request: geo_worker::ProjectEstimateRequest,
    ) -> Result<Value, HostOpError> {
        let op = HostOp::ProjectEstimate;
        crate::project_tools::estimate(self.content_state(op)?, scope)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn project_start(
        &self,
        scope: &TenantScope,
        request: geo_worker::ProjectStartRequest,
    ) -> Result<geo_domain::ProjectStartAcceptance, HostOpError> {
        let op = HostOp::ProjectStart;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        crate::project_tools::start(
            self.content_state(op)?,
            scope,
            request.expected_revision,
            &request.idempotency_key,
        )
        .await
        .map_err(|error| worker_error(op, error))
    }

    async fn content_distribute_request(
        &self,
        scope: &TenantScope,
        request: ContentDistributeRequest,
    ) -> Result<ContentDistributeRef, HostOpError> {
        let op = HostOp::ContentDistributeRequest;
        let accepted = crate::accept_content_distribution_request(
            self.content_state(op)?,
            scope,
            crate::SingleArticleDistributionRequest {
                content_asset_id: request.content_asset_id,
                content_revision_id: request.content_revision_id,
                account_id: request.account_id,
                placement_slot: request.placement_slot,
                format: request.format,
                withdraw_after_publish: false,
            },
            request.idempotency_key,
        )
        .await
        .map_err(|error| single_article_error(op, error))?;
        Ok(content_distribute_ref(accepted))
    }

    async fn content_distribute_read(
        &self,
        scope: &TenantScope,
        request: ContentDistributeReadRequest,
    ) -> Result<ContentDistributeRef, HostOpError> {
        let op = HostOp::ContentDistributeRead;
        let state = self.content_state(op)?;
        let mut result = crate::read_content_distribution_request(state, scope, request.request_id)
            .await
            .map(content_distribute_ref)
            .map_err(|error| single_article_error(op, error))?;
        let publication =
            crate::read_content_distribution_publication(state, scope, request.request_id)
                .await
                .map_err(|error| single_article_error(op, error))?;
        result.channel_target_id = publication.channel_target_id;
        result.attempt_id = publication.attempt_id;
        result.outcome = publication.outcome.map(|outcome| {
            serde_json::to_value(outcome)
                .expect("known publication outcome")
                .as_str()
                .expect("known outcome serialized as string")
                .to_owned()
        });
        result.fixture = publication.fixture;
        result.public_url = publication.public_url;
        Ok(result)
    }

    async fn distribution_start(
        &self,
        scope: &TenantScope,
        request: DistributionStartRequest,
    ) -> Result<DistributionManifestRef, HostOpError> {
        let op = HostOp::DistributionStart;
        let state = self.content_state(op)?;
        let cycle_id = match request.cycle_id {
            Some(id) => id,
            None => current_distribution_cycle(state, scope)
                .await
                .map_err(|error| worker_error(op, error))?,
        };
        let service = state.distribution_service();
        let frozen = service
            .freeze(scope, cycle_id)
            .await
            .map_err(|error| worker_error(op, error))?;
        service
            .resume(scope, frozen.manifest_id, 1)
            .await
            .map(distribution_ref)
            .map_err(|error| worker_error(op, error))
    }

    async fn distribution_read(
        &self,
        scope: &TenantScope,
        request: DistributionReadRequest,
    ) -> Result<DistributionManifestRef, HostOpError> {
        let op = HostOp::DistributionRead;
        let state = self.content_state(op)?;
        let manifest = if let Some(manifest_id) = request.manifest_id {
            scoped_distribution_manifest(state, scope, manifest_id).await
        } else {
            let cycle_id = match request.cycle_id {
                Some(id) => id,
                None => current_distribution_cycle(state, scope)
                    .await
                    .map_err(|error| worker_error(op, error))?,
            };
            state
                .distribution_service()
                .latest_for_cycle(scope, cycle_id)
                .await
                .map_err(|error| worker_error(op, error))?
                .ok_or_else(|| AppError::not_found("distribution manifest not frozen"))
        }
        .map_err(|error| worker_error(op, error))?;
        Ok(distribution_ref(manifest))
    }

    async fn distribution_resume(
        &self,
        scope: &TenantScope,
        request: DistributionResumeRequest,
    ) -> Result<DistributionManifestRef, HostOpError> {
        let op = HostOp::DistributionResume;
        let state = self.content_state(op)?;
        scoped_distribution_manifest(state, scope, request.manifest_id)
            .await
            .map_err(|error| worker_error(op, error))?;
        state
            .distribution_service()
            .resume_from(scope, request.manifest_id, 4, request.after_ordinal)
            .await
            .map(distribution_ref)
            .map_err(|error| worker_error(op, error))
    }

    async fn distribution_targets_read(
        &self,
        scope: &TenantScope,
        request: DistributionTargetsReadRequest,
    ) -> Result<DistributionTargetsPage, HostOpError> {
        let op = HostOp::DistributionTargetsRead;
        let state = self.content_state(op)?;
        scoped_distribution_manifest(state, scope, request.manifest_id)
            .await
            .map_err(|error| worker_error(op, error))?;
        let page = state
            .distribution_service()
            .targets(
                scope,
                request.manifest_id,
                request.after_ordinal,
                request.limit.unwrap_or(25) as usize,
            )
            .await
            .map_err(|error| worker_error(op, error))?;
        let service = state.distribution_service();
        let mut items = Vec::with_capacity(page.rows.len());
        for target in page.rows {
            let binding = if target.publication_intent_id.is_some() {
                service
                    .publication_target(scope, request.manifest_id, target.target_id)
                    .await
                    .map_err(|error| worker_error(op, error))?
            } else {
                None
            };
            let mut item = distribution_target_ref(target);
            if let Some(binding) = binding {
                item.original_channel_target_id = Some(binding.channel_target_id);
                item.publication_lookup =
                    distribution_lookup_summary(state, scope, binding.channel_target_id)
                        .await
                        .map_err(|error| worker_error(op, error))?;
            }
            items.push(item);
        }
        Ok(DistributionTargetsPage {
            manifest_id: page.manifest_id,
            expected_count: page.expected_count,
            items,
            next_ordinal: page.next_ordinal,
        })
    }

    async fn content_start(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentStartRequest,
    ) -> Result<geo_worker::ContentExecutionRef, HostOpError> {
        let op = HostOp::ContentStart;
        crate::content_tools::start(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_execution_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentExecutionReadRequest,
    ) -> Result<geo_worker::ContentExecutionRef, HostOpError> {
        let op = HostOp::ContentExecutionRead;
        crate::content_tools::read(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_create(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentCreateRequest,
    ) -> Result<geo_worker::ContentExecutionRef, HostOpError> {
        let op = HostOp::ContentCreate;
        crate::content_tools::create(self.content_state(op)?, scope, request)
            .await
            .map_err(content_create_error)
    }

    async fn content_items_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentItemsReadRequest,
    ) -> Result<geo_worker::ContentItemsPage, HostOpError> {
        let op = HostOp::ContentItemsRead;
        crate::content_tools::items(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_source_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentSourceReadRequest,
    ) -> Result<geo_worker::ContentSourcePage, HostOpError> {
        let op = HostOp::ContentSourceRead;
        crate::content_tools::source_read(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_prepare(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentPrepareRequest,
    ) -> Result<geo_worker::ContentItemRef, HostOpError> {
        let op = HostOp::ContentPrepare;
        crate::content_tools::prepare(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_generate_begin(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentStepRequest,
    ) -> Result<geo_worker::ContentGenerateBeginResult, HostOpError> {
        let op = HostOp::ContentGenerateBegin;
        crate::content_tools::generate_begin(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_generate_finish(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentGenerateFinishRequest,
    ) -> Result<geo_worker::ContentItemRef, HostOpError> {
        let op = HostOp::ContentGenerateFinish;
        crate::content_tools::generate_finish(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_check_begin(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentStepRequest,
    ) -> Result<geo_worker::ContentCheckBeginResult, HostOpError> {
        let op = HostOp::ContentCheckBegin;
        crate::content_tools::check_begin(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_check_finish(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentCheckFinishRequest,
    ) -> Result<geo_worker::ContentItemRef, HostOpError> {
        let op = HostOp::ContentCheckFinish;
        crate::content_tools::check_finish(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_repair_begin(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentStepRequest,
    ) -> Result<geo_worker::ContentRepairBeginResult, HostOpError> {
        let op = HostOp::ContentRepairBegin;
        crate::content_tools::repair_begin(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_repair_finish(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentRepairFinishRequest,
    ) -> Result<geo_worker::ContentItemRef, HostOpError> {
        let op = HostOp::ContentRepairFinish;
        crate::content_tools::repair_finish(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn content_media_list(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentMediaListRequest,
    ) -> Result<geo_worker::ContentMediaPage, HostOpError> {
        let op = HostOp::ContentMediaList;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let result =
            crate::content_media_tools::list(self.content_state(op)?, scope, request.clone())
                .await
                .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn content_media_bind(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentMediaBindRequest,
        attachments: &[AttachmentReference],
    ) -> Result<geo_worker::ContentMediaRef, HostOpError> {
        let op = HostOp::ContentMediaBind;
        request.validate(attachments)?;
        let result =
            crate::content_media_tools::bind(self.content_state(op)?, scope, request, attachments)
                .await
                .map_err(|error| worker_error(op, error))?;
        result
            .validate()
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn content_document_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentDocumentReadRequest,
    ) -> Result<geo_worker::ContentDocumentSnapshot, HostOpError> {
        let op = HostOp::ContentDocumentRead;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let result =
            crate::content_media_tools::read(self.content_state(op)?, scope, request.clone())
                .await
                .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn content_document_revise(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentDocumentReviseRequest,
    ) -> Result<geo_worker::ContentDocumentReviseReceipt, HostOpError> {
        let op = HostOp::ContentDocumentRevise;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let result =
            crate::content_media_tools::revise(self.content_state(op)?, scope, request.clone())
                .await
                .map_err(|error| {
                    if error.code == ErrorCode::Conflict {
                        HostOpError::conflict(op, error.message)
                    } else {
                        worker_error(op, error)
                    }
                })?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn content_media_insert(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentMediaInsertRequest,
    ) -> Result<geo_worker::ContentMediaInsertReceipt, HostOpError> {
        let op = HostOp::ContentMediaInsert;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let result =
            crate::content_media_tools::insert(self.content_state(op)?, scope, request.clone())
                .await
                .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn content_close(
        &self,
        scope: &TenantScope,
        request: geo_worker::ContentCloseRequest,
    ) -> Result<geo_worker::ContentHandoffRef, HostOpError> {
        let op = HostOp::ContentClose;
        crate::content_tools::close(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }
    async fn channel_discover(
        &self,
        scope: &TenantScope,
        request: ChannelDiscoverRequest,
    ) -> Result<ChannelDiscoveryPage, HostOpError> {
        let op = HostOp::ChannelDiscover;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.channel_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "channel service is not configured")
        })?;
        let result = service
            .discover(scope, request.clone())
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn channel_plan(
        &self,
        scope: &TenantScope,
        request: ChannelPlanRequest,
    ) -> Result<ChannelPlanReceipt, HostOpError> {
        let op = HostOp::ChannelPlan;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.channel_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "channel service is not configured")
        })?;
        let result = service
            .plan(scope, request.clone())
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn question_discover(
        &self,
        scope: &TenantScope,
        request: QuestionDiscoverRequest,
    ) -> Result<QuestionDiscoveryPage, HostOpError> {
        let op = HostOp::QuestionDiscover;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.question_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "question-set service is not configured")
        })?;
        let result = service
            .discover(scope, request.clone())
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn question_create(
        &self,
        scope: &TenantScope,
        request: geo_worker::CreateQuestionSet,
    ) -> Result<QuestionWriteReceipt, HostOpError> {
        let op = HostOp::QuestionCreate;
        geo_worker::host::validate_question_create(&request)
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.question_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "question-set service is not configured")
        })?;
        let result = service
            .create(scope, request)
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate()
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn question_revise(
        &self,
        scope: &TenantScope,
        request: QuestionReviseRequest,
    ) -> Result<QuestionWriteReceipt, HostOpError> {
        let op = HostOp::QuestionRevise;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let requested_set_id = request.question_set_id;
        let service = self.question_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "question-set service is not configured")
        })?;
        let result = service
            .revise(scope, request)
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate()
            .map_err(|reason| HostOpError::internal(op, reason))?;
        if result.question_set_id != requested_set_id {
            return Err(HostOpError::internal(
                op,
                "question revision returned another set",
            ));
        }
        Ok(result)
    }

    async fn measurement_options(
        &self,
        scope: &TenantScope,
        request: MeasurementOptionsRequest,
    ) -> Result<MeasurementOptionsResult, HostOpError> {
        let op = HostOp::MeasurementOptions;
        crate::standalone_measurements::agent_options(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn measurement_plan_create(
        &self,
        scope: &TenantScope,
        request: MeasurementPlanCreateRequest,
        origin: Option<geo_domain::RunId>,
    ) -> Result<MeasurementPlanReceipt, HostOpError> {
        let op = HostOp::MeasurementPlanCreate;
        crate::standalone_measurements::create_agent_plan(
            self.content_state(op)?,
            scope,
            request,
            origin,
        )
        .await
        .map_err(|error| worker_error(op, error))
    }

    async fn measurement_plan_read(
        &self,
        scope: &TenantScope,
        request: MeasurementPlanReadRequest,
    ) -> Result<MeasurementPlanStatus, HostOpError> {
        let op = HostOp::MeasurementPlanRead;
        crate::standalone_measurements::read_agent_plan(self.content_state(op)?, scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn channel_manifest_read(
        &self,
        scope: &TenantScope,
        request: ChannelManifestReadRequest,
    ) -> Result<ChannelManifestPage, HostOpError> {
        let op = HostOp::ChannelManifestRead;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.channel_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "channel service is not configured")
        })?;
        let result = service
            .manifest_read(scope, request.clone())
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(&request)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn channel_target_execute(
        &self,
        scope: &TenantScope,
        request: ChannelTargetExecuteRequest,
    ) -> Result<ChannelExecutionResult, HostOpError> {
        let op = HostOp::ChannelTargetExecute;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        let service = self.channel_service.as_ref().ok_or_else(|| {
            HostOpError::capability_missing(op, "channel service is not configured")
        })?;
        let result = service
            .target_execute(scope, request.clone())
            .await
            .map_err(|error| worker_error(op, error))?;
        result
            .validate_for(request.target_id)
            .map_err(|reason| HostOpError::internal(op, reason))?;
        Ok(result)
    }

    async fn report_get(
        &self,
        scope: &TenantScope,
        request: ReportGetRequest,
    ) -> Result<ReportResult, HostOpError> {
        self.reports(HostOp::ReportGet)?
            .get_agent_report(scope, request)
            .await
            .map_err(|error| worker_error(HostOp::ReportGet, error))
    }

    async fn report_preview(
        &self,
        scope: &TenantScope,
        request: ReportPreviewRequest,
    ) -> Result<ReportPreviewResult, HostOpError> {
        self.reports(HostOp::ReportPreview)?
            .preview_agent_report(scope, request, Utc::now())
            .await
            .map_err(|error| worker_error(HostOp::ReportPreview, error))
    }

    async fn report_reduce(
        &self,
        scope: &TenantScope,
        request: ReportReduceRequest,
    ) -> Result<ReportResult, HostOpError> {
        self.reports(HostOp::ReportReduce)?
            .reduce_agent_report(scope, request, Utc::now())
            .await
            .map_err(|error| worker_error(HostOp::ReportReduce, error))
    }

    async fn measurement_correction_save(
        &self,
        scope: &TenantScope,
        request: geo_domain::CorrectionRequest,
    ) -> Result<geo_domain::MeasurementCorrection, HostOpError> {
        let op = HostOp::MeasurementCorrectionSave;
        self.reports(op)?
            .save_correction(scope, request)
            .await
            .map_err(|error| worker_error(op, error))
    }

    async fn knowledge_import_attachments(
        &self,
        scope: &TenantScope,
        request: geo_worker::KnowledgeImportAttachmentsRequest,
        attachments: &[AttachmentReference],
    ) -> Result<geo_worker::KnowledgeImportAttachmentsResult, HostOpError> {
        let mut items = Vec::with_capacity(request.items.len());
        for requested in request.items {
            let result = async {
                let bound = attachments
                    .iter()
                    .find(|attachment| {
                        attachment.attachment_id.as_uuid() == requested.attachment_id
                    })
                    .ok_or_else(|| {
                        AppError::new(ErrorCode::Forbidden, "attachment is not bound to this turn")
                    })?;
                let (object, filename) = self
                    .knowledge
                    .get_attachment_object(scope, requested.attachment_id)
                    .await?
                    .ok_or_else(|| AppError::not_found("attachment not found"))?;
                if bound.object_id != object.object_id.to_string()
                    || bound.filename != filename
                    || bound.object_version.as_deref()
                        != Some(object.object_version.to_string().as_str())
                    || bound.sha256.as_deref() != Some(object.sha256.as_str())
                    || bound.size_bytes != Some(object.actual_size)
                    || bound.media_type.as_deref() != Some(object.detected_media_type.as_str())
                {
                    return Err(AppError::conflict(
                        "attachment binding no longer matches the committed object",
                    ));
                }
                let response = self
                    .knowledge
                    .import_batch(
                        scope,
                        vec![ImportItem {
                            client_item_id: format!("agent-attachment:{}", requested.attachment_id),
                            kind: SourceKind::Object,
                            name: filename,
                            purpose: requested.purpose,
                            text: None,
                            url: None,
                            object_id: Some(object.object_id),
                            knowledge_release_id: None,
                        }],
                    )
                    .await?;
                response.items.into_iter().next().ok_or_else(|| {
                    AppError::new(ErrorCode::Internal, "attachment import produced no receipt")
                })
            }
            .await;
            let mut item = geo_worker::KnowledgeImportAttachmentResultItem {
                attachment_id: requested.attachment_id,
                import_job_id: None,
                status: ImportStatus::Failed,
                source_id: None,
                source_version_id: None,
                knowledge_release_id: None,
                error: None,
            };
            match result {
                Ok(receipt) => {
                    item.status = receipt.status;
                    item.import_job_id = receipt.import_job.map(|job| job.import_job_id);
                    item.source_id = receipt.source.map(|source| source.source_id);
                    // A queued PDF can have a staging version, but no usable
                    // evidence until its release is actually persisted.
                    if matches!(item.status, ImportStatus::Succeeded | ImportStatus::Partial) {
                        item.source_version_id = receipt
                            .source_version
                            .map(|version| version.source_version_id);
                        item.knowledge_release_id =
                            receipt.release.map(|release| release.knowledge_release_id);
                    }
                    item.error = receipt.error;
                }
                Err(error) => item.error = Some(error),
            }
            items.push(item);
        }
        Ok(geo_worker::KnowledgeImportAttachmentsResult { items })
    }

    async fn knowledge_import_url(
        &self,
        scope: &TenantScope,
        request: geo_worker::KnowledgeImportUrlRequest,
    ) -> Result<geo_worker::KnowledgeImportUrlResult, HostOpError> {
        let op = HostOp::KnowledgeImportUrl;
        let response = self
            .knowledge
            .import_batch(
                scope,
                vec![ImportItem {
                    client_item_id: format!(
                        "agent-url:{}",
                        geo_domain::sha256_hex(request.idempotency_key.as_bytes())
                    ),
                    kind: SourceKind::Url,
                    name: request.name.unwrap_or_else(|| "Webpage".to_owned()),
                    purpose: request.purpose,
                    text: None,
                    url: Some(request.url),
                    object_id: None,
                    knowledge_release_id: None,
                }],
            )
            .await
            .map_err(|error| worker_error(op, error))?;
        let receipt = response
            .items
            .into_iter()
            .next()
            .ok_or_else(|| HostOpError::internal(op, "webpage import produced no receipt"))?;
        let ready = matches!(
            receipt.status,
            ImportStatus::Succeeded | ImportStatus::Partial
        );
        Ok(geo_worker::KnowledgeImportUrlResult {
            status: receipt.status,
            import_job_id: receipt.import_job.map(|job| job.import_job_id),
            source_id: receipt.source.map(|source| source.source_id),
            source_version_id: receipt
                .source_version
                .filter(|_| ready)
                .map(|version| version.source_version_id),
            knowledge_release_id: receipt
                .release
                .filter(|_| ready)
                .map(|release| release.knowledge_release_id),
            error: receipt.error,
        })
    }

    async fn knowledge_import_status(
        &self,
        scope: &TenantScope,
        request: geo_worker::KnowledgeImportStatusRequest,
    ) -> Result<KnowledgeImportProgress, HostOpError> {
        let op = HostOp::KnowledgeImportStatus;
        self.knowledge
            .get_import_progress(scope, request.import_job_id, request.purpose)
            .await
            .map_err(|error| worker_error(op, error))?
            .ok_or_else(|| HostOpError::not_found(op, "import job not found"))
    }

    async fn model_complete(
        &self,
        scope: &TenantScope,
        request: ModelCompletionRequest,
    ) -> Result<ModelCompletion, HostOpError> {
        let provider = self.model_provider.clone().or_else(|| {
            self.content_state.as_ref().and_then(|state| {
                state
                    .content_model
                    .read()
                    .expect("content model lock")
                    .clone()
            })
        });
        let Some(provider) = provider else {
            return Err(HostOpError::capability_missing(
                HostOp::ModelComplete,
                "no model provider bridge is configured",
            ));
        };
        provider.complete(scope, &request).await
    }

    async fn knowledge_text_read(
        &self,
        scope: &TenantScope,
        request: geo_worker::KnowledgeTextReadRequest,
    ) -> Result<geo_worker::KnowledgeTextReadResult, HostOpError> {
        let op = HostOp::KnowledgeTextRead;
        let missing = || HostOpError::not_found(op, "source version content not found");
        let source = self
            .knowledge
            .get_source(scope, request.source_id)
            .await
            .map_err(|error| worker_error(op, error))?
            .ok_or_else(missing)?;
        let source_version = self
            .knowledge
            .get_source_version(scope, request.source_id, request.source_version_id)
            .await
            .map_err(|error| worker_error(op, error))?
            .ok_or_else(missing)?;
        let content = self
            .knowledge
            .get_source_version_content(scope, request.source_id, request.source_version_id)
            .await
            .map_err(|error| worker_error(op, error))?
            .ok_or_else(missing)?;
        Ok(geo_worker::KnowledgeTextReadResult {
            source,
            source_version,
            content,
        })
    }

    async fn knowledge_text_revise(
        &self,
        scope: &TenantScope,
        request: geo_worker::KnowledgeTextReviseRequest,
    ) -> Result<geo_domain::SourceTextRevisionReceipt, HostOpError> {
        let op = HostOp::KnowledgeTextRevise;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        self.knowledge
            .revise_source_text(
                scope,
                request.source_id,
                request.expected_revision,
                &request.idempotency_key,
                geo_domain::ReviseSourceTextCommand {
                    base_version_id: request.base_version_id,
                    media_type: request.media_type,
                    text: request.text,
                },
            )
            .await
            .map_err(|error| {
                if error.code == ErrorCode::Conflict {
                    let reason = error
                        .details
                        .as_ref()
                        .and_then(|details| details.get("reason"))
                        .and_then(Value::as_str);
                    return match reason {
                        Some("idempotency_conflict") => {
                            HostOpError::idempotency_conflict(op, error.message)
                        }
                        Some("source_revision_conflict") => {
                            HostOpError::conflict(op, "source_revision_conflict")
                        }
                        Some("source_parse_in_progress") => {
                            HostOpError::conflict(op, "source_parse_in_progress")
                        }
                        _ => HostOpError::conflict(op, error.message),
                    };
                }
                worker_error(op, error)
            })
    }

    async fn manifest_read(
        &self,
        scope: &TenantScope,
        request: ManifestReadRequest,
    ) -> Result<ManifestPage, HostOpError> {
        let op = HostOp::ManifestRead;
        request
            .validate()
            .map_err(|reason| HostOpError::invalid_request(op, reason))?;
        if request.kind != ManifestKind::Document {
            return Err(HostOpError::capability_missing(
                op,
                "distribution manifest iteration is not implemented yet",
            ));
        }
        // Discovery needs a Rust-owned cycle/run binding. An arbitrary JS
        // request must not select whichever project manifest happens to exist.
        let manifest_id = request.manifest_id.ok_or_else(|| {
            HostOpError::invalid_request(op, "a bound document manifest ID is required")
        })?;
        if manifest_id.is_nil() {
            return Err(HostOpError::invalid_request(
                op,
                "manifest ID must be non-zero",
            ));
        }
        let limit = request.limit.unwrap_or(100);
        if !(1..=100).contains(&limit) {
            return Err(HostOpError::invalid_request(
                op,
                "limit must be between 1 and 100",
            ));
        }
        let manifest = self
            .knowledge
            .get_document_manifest(scope, manifest_id)
            .await
            .map_err(|error| worker_error(op, error))?
            .ok_or_else(|| HostOpError::not_found(op, "document manifest not found"))?;
        if !manifest.sealed {
            return Err(HostOpError::failed(
                op,
                "document manifest is not a sealed snapshot",
            ));
        }
        if request
            .revision
            .is_some_and(|revision| revision != manifest.revision)
        {
            return Err(HostOpError::invalid_request(
                op,
                "document manifest revision does not match",
            ));
        }
        let offset = match request.cursor.as_deref() {
            Some(cursor) => {
                let (version, position, digest) = {
                    let mut parts = cursor.split('.');
                    match (parts.next(), parts.next(), parts.next(), parts.next()) {
                        (Some(version), Some(position), Some(digest), None) => {
                            (version, position, digest)
                        }
                        _ => {
                            return Err(HostOpError::invalid_request(
                                op,
                                "invalid manifest cursor",
                            ));
                        }
                    }
                };
                let offset = position
                    .parse::<usize>()
                    .map_err(|_| HostOpError::invalid_request(op, "invalid manifest cursor"))?;
                if version != "v1"
                    || offset >= manifest.items.len()
                    || digest
                        != manifest_cursor_digest(scope, manifest_id, manifest.revision, offset)
                {
                    return Err(HostOpError::invalid_request(
                        op,
                        "manifest cursor does not match the scoped snapshot",
                    ));
                }
                offset
            }
            None => 0,
        };
        let end = offset
            .saturating_add(limit as usize)
            .min(manifest.items.len());
        let items = manifest.items[offset..end]
            .iter()
            .map(|item| ManifestItem {
                branch_id: item.document_key.clone(),
                document_manifest_item_id: Some(item.document_manifest_item_id),
                planning_state: Some(match item.state {
                    DocumentManifestItemState::Planned => ManifestPlanningState::Planned,
                    DocumentManifestItemState::Blocked => ManifestPlanningState::Blocked,
                    DocumentManifestItemState::Deferred => ManifestPlanningState::Deferred,
                    DocumentManifestItemState::NotApplicable => {
                        ManifestPlanningState::NotApplicable
                    }
                }),
                block_reason: item.block_reason.clone(),
                // A planning item has no generated revision. Never manufacture
                // a UUID merely to satisfy a publishing-oriented DTO.
                document_revision_id: None,
                platform_target_id: None,
            })
            .collect();
        let next_cursor = (end < manifest.items.len()).then(|| {
            format!(
                "v1.{end}.{}",
                manifest_cursor_digest(scope, manifest_id, manifest.revision, end)
            )
        });
        Ok(ManifestPage {
            kind: ManifestKind::Document,
            manifest_id,
            revision: manifest.revision,
            state: match manifest.state {
                DocumentManifestState::AwaitingKnowledge => "awaiting_knowledge",
                DocumentManifestState::Planning => "planning",
                DocumentManifestState::Ready => "ready",
                DocumentManifestState::Closed => "closed",
            }
            .to_owned(),
            sealed: manifest.sealed,
            expected_count: manifest.expected_count,
            coverage: Some(ManifestCoverage {
                total: manifest.coverage.total,
                planned: manifest.coverage.planned,
                blocked: manifest.coverage.blocked,
                deferred: manifest.coverage.deferred,
                not_applicable: manifest.coverage.not_applicable,
            }),
            items,
            next_cursor,
        })
    }

    async fn publish_submit(
        &self,
        _scope: &TenantScope,
        _request: PublishRequest,
    ) -> Result<PublishReceipt, HostOpError> {
        Err(HostOpError::capability_missing(
            HostOp::Publish,
            "platform publishing is not implemented yet",
        ))
    }

    async fn measure_sample(
        &self,
        _scope: &TenantScope,
        _request: MeasureRequest,
    ) -> Result<MeasureSample, HostOpError> {
        Err(HostOpError::capability_missing(
            HostOp::Measure,
            "independent channel measurement is not implemented yet",
        ))
    }
}

fn manifest_cursor_digest(
    scope: &TenantScope,
    manifest_id: uuid::Uuid,
    revision: i32,
    offset: usize,
) -> String {
    geo_domain::sha256_hex(
        format!(
            "geo.manifest.page.v1|{}|{manifest_id}|{revision}|{offset}",
            scope.storage_key()
        )
        .as_bytes(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_bridge::ModelProviderBridge;
    use async_trait::async_trait;
    use geo_worker::HostOpErrorCode;
    use std::sync::Arc;

    #[test]
    fn configured_model_deadline_changes_only_the_model_host_budget() {
        let state = AppState::development();
        let runtime = EmbeddedAgentRuntime::configured(Arc::new(RepositoryHostOps::new(
            state.knowledge_repository(),
        )))
        .with_model_timeout(Duration::from_secs(180))
        .unwrap();
        let budgets = runtime.configured.as_ref().unwrap().budgets;
        for op in HostOp::ALL {
            let mut expected = HostOpBudgets::default().limits(op);
            if op == HostOp::ModelComplete {
                expected.timeout_ms = 180_000;
            }
            assert_eq!(budgets.limits(op), expected);
        }
        assert_eq!(TURN_DEADLINE, Duration::from_secs(600));
        assert!(runtime.with_model_timeout(Duration::ZERO).is_err());
    }

    #[test]
    fn single_article_idempotency_conflicts_are_typed_for_model_retries() {
        let duplicate = single_article_error(
            HostOp::ContentDistributeRequest,
            AppError::conflict("idempotency key reused for another request"),
        );
        assert_eq!(duplicate.code, HostOpErrorCode::IdempotencyConflict);
        let other = single_article_error(
            HostOp::ContentDistributeRequest,
            AppError::conflict("publication account is not ready"),
        );
        assert_eq!(other.code, HostOpErrorCode::Conflict);
    }

    #[test]
    fn content_request_conflicts_and_permission_failures_are_typed() {
        let duplicate = content_create_error(AppError::conflict(
            "content request ID was already used with different input",
        ));
        assert_eq!(duplicate.code, HostOpErrorCode::Conflict);
        let other = content_create_error(AppError::conflict("content run is unavailable"));
        assert_eq!(other.code, HostOpErrorCode::Conflict);
        let denied = content_create_error(AppError::forbidden("project write access required"));
        assert_eq!(denied.code, HostOpErrorCode::Denied);
    }

    #[test]
    fn single_article_projection_exposes_only_persisted_bounded_deferral() {
        let scope = TenantScope::new(
            geo_domain::DEVELOPMENT_OPERATOR_ID,
            geo_domain::DEVELOPMENT_TENANT_ID,
            Some(geo_domain::ProjectId::from(uuid::Uuid::new_v4())),
        );
        let request = geo_domain::ContentDistributionRequest {
            request_id: uuid::Uuid::new_v4(),
            scope,
            schema_version: 1,
            content_revision_id: uuid::Uuid::new_v4(),
            content_asset_id: uuid::Uuid::new_v4(),
            platform_id: "generic".into(),
            placement_slot: "article".into(),
            account_id: uuid::Uuid::new_v4(),
            account_owner_kind: "customer".into(),
            format: "markdown.v1".into(),
            withdraw_after_publish: false,
            idempotency_key_hash: "sensitive-opaque-key-hash".into(),
            request_hash: "sensitive-input-hash".into(),
            publication_intent_id: None,
            materialization_deferral: Some(geo_domain::ContentRequestDeferral {
                reason: geo_domain::ContentRequestDeferralReason::ConnectorUnavailable,
                attempts: 3,
                next_retry_at: chrono::DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
                    .unwrap()
                    .with_timezone(&Utc),
            }),
            created_at: Utc::now(),
        };
        let receipt = content_distribute_ref(request.clone());
        assert_eq!(receipt.request_id, request.request_id);
        assert_eq!(receipt.status, "accepted");
        assert!(receipt.publication_intent_id.is_none());
        let visible = serde_json::to_value(receipt).unwrap();
        assert_eq!(
            visible["materialization_deferral"]["reason"],
            "connector_unavailable"
        );
        assert_eq!(visible["materialization_deferral"]["attempts"], 3);
        assert_eq!(
            visible["materialization_deferral"]["next_retry_at"],
            "2026-01-02T03:04:05Z"
        );
        assert!(visible.get("scope").is_none());
        assert!(visible.get("account_owner_kind").is_none());
        assert!(visible.get("idempotency_key_hash").is_none());
        assert!(visible.get("request_hash").is_none());
        assert!(visible.get("created_at").is_none());
        assert!(!visible.to_string().contains("sensitive"));

        let mut ready = request;
        ready.materialization_deferral = None;
        assert!(
            serde_json::to_value(content_distribute_ref(ready))
                .unwrap()
                .get("materialization_deferral")
                .is_none()
        );
    }

    struct FakeModelProvider;

    #[async_trait]
    impl ModelProviderBridge for FakeModelProvider {
        async fn complete(
            &self,
            _scope: &TenantScope,
            request: &ModelCompletionRequest,
        ) -> Result<ModelCompletion, HostOpError> {
            Ok(ModelCompletion {
                text: request.prompt.clone(),
                tool_calls: Vec::new(),
                model: "fake-model".into(),
                prompt_tokens: 1,
                completion_tokens: 1,
                finish_reason: "stop".into(),
            })
        }
    }

    /// The published codes are a vocabulary, not a pass-through: a repository
    /// refusal must arrive at a script as one of the classes the surface
    /// declares.
    #[test]
    fn domain_failures_map_onto_the_declared_host_op_codes() {
        let cases = [
            (
                AppError::capability_missing("no adapter"),
                HostOpErrorCode::CapabilityMissing,
            ),
            (
                AppError::not_found("no such source"),
                HostOpErrorCode::NotFound,
            ),
            (
                AppError::invalid_request("query must not be empty"),
                HostOpErrorCode::InvalidRequest,
            ),
            (AppError::forbidden("not a writer"), HostOpErrorCode::Denied),
            (
                AppError::unauthorized("no session"),
                HostOpErrorCode::Denied,
            ),
            (
                AppError::conflict("already sealed"),
                HostOpErrorCode::Failed,
            ),
            (
                AppError::not_ready("still importing"),
                HostOpErrorCode::Failed,
            ),
        ];
        for (error, expected) in cases {
            let mapped = worker_error(HostOp::KnowledgeTextRead, error);
            assert_eq!(mapped.op, HostOp::KnowledgeTextRead);
            assert_eq!(mapped.code, expected, "{mapped:?}");
        }
    }

    #[tokio::test]
    async fn repository_host_ops_delegates_model_completion_to_injected_bridge() {
        let ops =
            RepositoryHostOps::new(Arc::new(geo_domain::MemoryKnowledgeRepository::default()))
                .with_model_provider(Arc::new(FakeModelProvider));
        let request = ModelCompletionRequest {
            prompt: "hello".into(),
            system: None,
            model: None,
            max_output_tokens: None,
            messages: Vec::new(),
            tools: Vec::new(),
        };
        let result = ops.model_complete(&test_scope(), request).await.unwrap();
        assert_eq!(result.text, "hello");
        assert_eq!(result.model, "fake-model");
    }

    #[tokio::test]
    async fn content_workflow_host_uses_the_current_content_model_after_assembly() {
        let state = AppState::development();
        let ops = RepositoryHostOps::new(state.knowledge_repository()).with_content(state.clone());
        let request = ModelCompletionRequest {
            prompt: "select exact evidence".into(),
            system: None,
            model: None,
            max_output_tokens: None,
            messages: vec![],
            tools: vec![],
        };
        assert_eq!(
            ops.model_complete(&test_scope(), request.clone())
                .await
                .unwrap_err()
                .code,
            HostOpErrorCode::CapabilityMissing
        );
        state.configure_content_model(Arc::new(FakeModelProvider));
        let completion = ops.model_complete(&test_scope(), request).await.unwrap();
        assert_eq!(completion.text, "select exact evidence");
        assert_eq!(completion.model, "fake-model");
    }

    #[test]
    fn search_projection_withholds_frozen_canaries_but_allows_ad_hoc_queries() {
        use geo_domain::*;
        let scope = test_scope();
        let now = Utc::now();
        let decoder = crate::DataForSeoSerpSource::new(
            Arc::new(
                geo_provider::dataforseo::DataForSeoClient::new(
                    "synthetic".into(),
                    "synthetic".into(),
                )
                .unwrap(),
            ),
            crate::DataForSeoSerpConfig {
                location_code: 2840,
                country: "US".into(),
                city: None,
                language_code: "en".into(),
            },
        )
        .unwrap();
        let mut measurement = SerpMeasurement {
            measurement_id: uuid::Uuid::new_v4(),
            source_key: "synthetic".into(),
            protocol: crate::SerpSource::protocol(&decoder, "canary-query"),
            target: None,
            target_rule_version: SERP_TARGET_RULE_VERSION.into(),
            question_binding: None,
            scheduled_at: now,
            created_at: now,
            state: SerpTaskState::Queued,
        };
        let observation: SerpObservation = serde_json::from_value(serde_json::json!({
            "observation_id":uuid::Uuid::new_v4(),"measurement_id":measurement.measurement_id,
            "attempt_id":uuid::Uuid::new_v4(),"raw_evidence_id":uuid::Uuid::new_v4(),"raw_sha256":"a".repeat(64),
            "parser_version":"synthetic.v1","provider_observed_at":null,"received_at":now,"analyzed_at":now,
            "status":"partial","actual_conditions":SerpActualConditions::default(),
            "coverage":{"requested_depth":10,"observed_organic_depth":1,"pages_received":1,"completion":"partial","truncated":true,"exhaustion_evidence_locator":null},
            "results":[{"kind":"organic","raw_kind":"organic","raw_url":"https://example.org/canary-url","normalized_url":"https://example.org/canary-url","host":"example.org",
                "normalization_version":SERP_URL_RULE_VERSION,"title":"canary-title","page":1,"position":1,"organic_rank":1,"absolute_position":1,"locator":"/items/0"}],
            "source_limitations":["requested_conditions_unverified"]
        })).unwrap();
        assert!(
            serp_tool_measurement(&scope, &measurement)
                .unwrap()
                .details_available
        );
        assert_eq!(
            serp_tool_observation(&measurement, &observation)
                .unwrap()
                .results
                .len(),
            1
        );
        measurement.question_binding = Some(FrozenQuestionBinding {
            reference: QuestionReference {
                question_id: uuid::Uuid::new_v4(),
                question_revision_id: uuid::Uuid::new_v4(),
                question_set_id: uuid::Uuid::new_v4(),
                question_set_version_id: uuid::Uuid::new_v4(),
            },
            purpose: QuestionPurpose::FrozenEvaluation,
            split_policy_version: "synthetic.v1".into(),
        });
        let projected = serp_tool_measurement(&scope, &measurement).unwrap();
        let result = serp_tool_observation(&measurement, &observation).unwrap();
        projected.validate_for(&scope).unwrap();
        result.validate_for(&projected).unwrap();
        assert!(result.target_match.is_none());
        assert_eq!(result.omitted_results, 1);
        let encoded = serde_json::to_string(&(projected, result)).unwrap();
        for canary in ["canary-query", "canary-url", "canary-title"] {
            assert!(!encoded.contains(canary));
        }
    }

    fn test_scope() -> TenantScope {
        TenantScope::new(
            uuid::Uuid::new_v4().into(),
            uuid::Uuid::new_v4().into(),
            Some(uuid::Uuid::new_v4().into()),
        )
    }

    /// An unconfigured runtime reports the same reason the domain's own missing
    /// runtime reports, so a client cannot tell the two apart and neither can be
    /// mistaken for a working deployment.
    #[tokio::test]
    async fn an_unconfigured_runtime_matches_the_domain_default() {
        let ours = EmbeddedAgentRuntime::unconfigured().capability().await;
        let theirs = geo_domain::MissingAgentRuntime.capability().await;
        assert_eq!(ours, theirs);
        assert!(!ours.is_available());
        assert_eq!(ours.reason.as_deref(), Some(RUNTIME_NOT_CONFIGURED));
    }

    /// An unconfigured runtime cannot run a turn either, so a configuration
    /// that cannot execute work cannot accept it.
    #[tokio::test]
    async fn an_unconfigured_runtime_refuses_to_run_a_turn() {
        let scope = TenantScope::new(
            uuid::Uuid::new_v4().into(),
            uuid::Uuid::new_v4().into(),
            Some(uuid::Uuid::new_v4().into()),
        );
        let error = EmbeddedAgentRuntime::unconfigured()
            .run_turn(&scope, turn_input())
            .await
            .expect_err("an unconfigured runtime must refuse to run a turn");
        assert_eq!(error.code, ErrorCode::CapabilityMissing);
        assert_eq!(error.message, RUNTIME_NOT_CONFIGURED);
    }

    /// The turn argument is the contract with the bundle, so it is asserted
    /// rather than left to whatever the request happened to carry.
    #[test]
    fn the_turn_argument_names_everything_a_bundle_needs() {
        let mut input = turn_input();
        let root_message_id = uuid::Uuid::new_v4().into();
        input.history = vec![
            geo_domain::TurnHistoryMessage {
                message_id: root_message_id,
                role: geo_domain::MessageRole::User,
                content: "earlier question".to_owned(),
                root_message_id,
                sequence: 1,
            },
            geo_domain::TurnHistoryMessage {
                message_id: uuid::Uuid::new_v4().into(),
                role: geo_domain::MessageRole::Assistant,
                content: "earlier answer".to_owned(),
                root_message_id,
                sequence: 2,
            },
        ];
        input.history_omitted_turns = 4;
        let argument: Value = serde_json::from_str(&turn_argument(&input)).expect("valid JSON");
        assert_eq!(argument["prompt"], "how long is the warranty?");
        assert_eq!(argument["query"], "how long is the warranty?");
        assert_eq!(argument["run_id"], input.run_id.to_string().as_str());
        assert_eq!(argument["turn_id"], input.turn_id.to_string().as_str());
        assert_eq!(
            argument["conversation_id"],
            input.conversation_id.to_string().as_str()
        );
        assert_eq!(
            argument["history"],
            serde_json::to_value(&input.history).unwrap()
        );
        assert_eq!(argument["history_omitted_turns"], 4);
        assert_eq!(argument["attachments"], json!([]));
        assert!(argument["history"][0].get("attachments").is_none());
        assert!(argument["history"][1].get("metadata").is_none());
    }

    /// A thrown host-op failure keeps its declared class instead of degrading
    /// into an opaque internal error, so an unfinished provider bridge is
    /// recorded as the capability gap it is.
    #[test]
    fn a_thrown_host_op_failure_keeps_its_declared_class() {
        let thrown = WorkerError::new(
            "call",
            r#"Uncaught GeoHostOpError: {"code":"capability_missing","op":"model_complete","message":"no model provider bridge is configured"}"#,
        );
        let mapped = turn_failure(thrown);
        assert_eq!(mapped.code, ErrorCode::CapabilityMissing);

        let denied = WorkerError::new(
            "call",
            r#"Uncaught GeoHostOpError: {"code":"denied","op":"publish_submit","message":"not permitted"}"#,
        );
        assert_eq!(turn_failure(denied).code, ErrorCode::Forbidden);

        // A failure that never reached an op cannot claim a host-op class.
        let unloadable = WorkerError::new("evaluate", "SyntaxError: unexpected token");
        assert_eq!(turn_failure(unloadable).code, ErrorCode::Internal);

        let opaque = WorkerError::new("call", "Uncaught Error: turn exploded");
        assert_eq!(turn_failure(opaque).code, ErrorCode::Internal);
    }

    fn turn_input() -> TurnInput {
        TurnInput {
            conversation_id: geo_domain::ConversationId::from(uuid::Uuid::new_v4()),
            message_id: geo_domain::MessageId::from(uuid::Uuid::new_v4()),
            turn_id: geo_domain::TurnId::from(uuid::Uuid::new_v4()),
            run_id: geo_domain::RunId::from(uuid::Uuid::new_v4()),
            prompt: "how long is the warranty?".to_owned(),
            attachments: Vec::new(),
            history: Vec::new(),
            history_omitted_turns: 0,
        }
    }
}

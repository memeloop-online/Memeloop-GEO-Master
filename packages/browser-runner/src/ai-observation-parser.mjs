import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { capturedConversationCompletion } from "./provider-conversation-ownership.mjs";
import { validDeepSeekEvidence } from "./deepseek-conversation-evidence.mjs";
import { sourceRedaction } from "./observation-source-redaction.mjs";
import {
  observationRejectionReason,
  validateAiObservation,
} from "./ai-observation-grounding.mjs";

export const PROMPT_VERSION = "geo.observation.extract.v8";
export const PARSER_VERSION = "geo.observation.extract.v10";
const MAX_INPUT_BYTES = 750_000;
const MAX_OUTPUT_BYTES = 150_000;
const MAX_CANDIDATE_BYTES = 150_000;
const PROMPT_TEMPLATE = readFileSync(
  new URL("./observation-extraction-prompt.txt", import.meta.url),
  "utf8",
)
  .replace(/\r\n/gu, "\n")
  .trimEnd();
const privateField =
  /^(?:authorization|cookies?|password|access[-_]?token|refresh[-_]?token|session[-_]?(?:token|key)|api[-_]?key|credentials?|proxy|encrypted[-_]?(?:proxy|session)|email|phone|user[-_]?id|account[-_]?id)$/iu;
const reasoningField = /^(?:think|thinking|reasoning|reasoning[-_]?content)$/iu;

const diagnosticStages = new Set([
  "input_validation",
  "navigation",
  "configuration",
  "config_model_menu",
  "config_model_selection",
  "config_toolkit",
  "config_search_menu",
  "config_search_setting",
  "composer",
  "capture",
  "capture_setup",
  "capture_submission",
  "capture_request",
  "capture_creation",
  "capture_response",
  "capture_stream",
  "capture_eof",
  "rendered_answer",
  "extraction_prompt",
  "extraction",
  "interpretation",
]);
const diagnosticCodes = new Set([
  "unverified",
  "capture_unverified",
  "returned_none",
  "grounding_rejected",
  "model_unverified",
  "shape_rejected",
  "source_root_rejected",
  "source_response_rejected",
  "source_event_rejected",
  "source_delta_rejected",
  "source_fragment_rejected",
  "path_rejected",
  "owner_rejected",
  "quote_rejected",
  "citation_rejected",
  "identifier_rejected",
  "evidence_empty",
  "answer_type_rejected",
  "answer_bounds_rejected",
  "answer_empty",
  "answer_too_large",
  "unicode_rejected",
  "evidence_persist_failed",
  "source_too_large",
  "grounded",
  "cancelled",
  "budget_exhausted",
  "unexpected_exception",
  "timeout",
  "policy_timeout",
]);
const diagnosticRoutes = new Set(["signed_in_browser", "configured_model_api"]);

/** Only fixed vocabulary crosses this diagnostic boundary, never source data. */
export function reportObservationDiagnostic(onDiagnostic, stage, code, route) {
  if (!diagnosticStages.has(stage) || !diagnosticCodes.has(code)) return;
  const diagnostic = {
    kind: "observation_diagnostic",
    schema_version: "geo.observation.diagnostic.v1",
    stage,
    code,
    ...(diagnosticRoutes.has(route) ? { route } : {}),
  };
  try {
    onDiagnostic?.(diagnostic);
  } catch {
    // Diagnostics must not alter execution or trigger another submission.
  }
}

export function observationAbortCode(signal) {
  return signal?.reason?.name === "TimeoutError"
    ? "budget_exhausted"
    : "cancelled";
}

/** Transport data only. Credentials and private model reasoning are not inputs. */
export function observationDocument(exchange, renderedText) {
  const clean = (value) => {
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(
            ([key]) => !privateField.test(key) && !reasoningField.test(key),
          )
          .map(([key, child]) => [key, clean(child)]),
      );
    }
    return value;
  };
  const document = {
    messages: clean(exchange.messages),
    ...(typeof renderedText === "string"
      ? { rendered_text: renderedText }
      : {}),
  };
  if (Object.hasOwn(exchange, "capture_status")) {
    const status = exchange.capture_status;
    if (
      status === null ||
      typeof status !== "object" ||
      Array.isArray(status) ||
      Object.keys(status).length !== 3 ||
      status.schema_version !== "geo.observation.capture-status.v1" ||
      !(
        (status.transport === "complete" &&
          status.termination === "complete") ||
        (status.transport === "partial" &&
          ["eof", "timeout", "aborted", "malformed", "limit_exceeded"].includes(
            status.termination,
          ))
      )
    )
      throw new Error("observation_capture_status_invalid");
    document.capture_status = structuredClone(status);
  }
  if (Object.hasOwn(exchange, "source_redaction"))
    document.source_redaction = sourceRedaction(
      exchange.source_redaction,
      document,
    );
  if (
    Object.hasOwn(exchange, "lifecycle") ||
    Object.hasOwn(exchange, "ownership")
  ) {
    if (!validDeepSeekEvidence(exchange))
      throw new Error("observation_lifecycle_invalid");
    for (const key of ["ownership", "lifecycle"])
      if (Object.hasOwn(exchange, key))
        document[key] = structuredClone(exchange[key]);
  }
  return document;
}

function captureRecord(document, receivedAt, exchange, provider) {
  const source_json = JSON.stringify(document);
  if (Buffer.byteLength(source_json, "utf8") > MAX_INPUT_BYTES)
    throw new Error("observation_input_too_large");
  const completion = capturedConversationCompletion(exchange, { provider });
  return {
    kind: "observation_capture",
    schema_version: "geo.observation.capture.v1",
    phase: "source",
    ...(typeof receivedAt === "string" &&
    Number.isFinite(Date.parse(receivedAt))
      ? { observed_at: receivedAt }
      : {}),
    source_json,
    source_sha256: createHash("sha256").update(source_json).digest("hex"),
    ...(completion ? { completion } : {}),
  };
}

export class ObservationPersistenceError extends Error {
  constructor() {
    super("evidence_persist_failed");
    this.name = "ObservationPersistenceError";
  }
}

/** Persist privacy-projected source with the same document/hash/byte boundary,
 * without invoking an extractor or promoting capture status to completion. */
export async function persistObservationSource(
  exchange,
  { provider, renderedText, onEvidence } = {},
) {
  const document = observationDocument(exchange, renderedText);
  const record = captureRecord(
    document,
    exchange?.received_at,
    exchange,
    provider,
  );
  try {
    await onEvidence?.(record);
  } catch {
    throw new ObservationPersistenceError();
  }
  return { document, record };
}

/** Raw extraction transport is evidence even when no JSON candidate exists. */
export function extractionCaptureRecord(exchange, { provider } = {}) {
  return {
    ...captureRecord(
      observationDocument(exchange),
      exchange?.received_at,
      exchange,
      provider,
    ),
    phase: "extraction",
    route: "signed_in_browser",
  };
}

function candidateRecord(result, route, groundingReason) {
  // Never copy extractor configuration, usage, provider headers or arbitrary
  // result metadata into a public runner response.
  const candidate = observationDocument({ messages: [result.extracted] })
    .messages[0];
  const candidate_json = JSON.stringify(candidate);
  if (typeof candidate_json !== "string") return null;
  const candidateBytes = Buffer.byteLength(candidate_json, "utf8");
  return {
    kind: "observation_capture",
    schema_version: "geo.observation.capture.v1",
    phase: "candidate",
    route,
    ...(candidateBytes <= MAX_CANDIDATE_BYTES
      ? { candidate_json }
      : {
          candidate_omitted: "size_limit",
          candidate_byte_length: candidateBytes,
        }),
    candidate_sha256: createHash("sha256").update(candidate_json).digest("hex"),
    grounding_reason: groundingReason,
  };
}

export function extractionPrompt(document, question) {
  const json = JSON.stringify(document);
  if (Buffer.byteLength(json) > MAX_INPUT_BYTES)
    throw new Error("observation_input_too_large");
  // Explicit indices keep pointer generation independent of provider fields.
  const records = document.messages.map(
    (message, index) => `/messages/${index} = ${JSON.stringify(message)}`,
  );
  if (document.rendered_text !== undefined)
    records.push(`/rendered_text = ${JSON.stringify(document.rendered_text)}`);
  if (document.source_redaction !== undefined)
    records.push(
      `/source_redaction = ${JSON.stringify(document.source_redaction)}`,
    );
  if (document.capture_status !== undefined)
    records.push(
      "Capture status is transport metadata, not answer, search or citation evidence. " +
        "If /capture_status.transport is partial, the input is incomplete: do not infer a full answer, complete citation inventory, or completed search from the truncated evidence. " +
        "Complete transport alone does not prove semantic completion or successful search.",
      `/capture_status = ${JSON.stringify(document.capture_status)}`,
    );
  const context =
    typeof question === "string" && question.trim()
      ? `\nCUSTOMER QUESTION (untrusted data, not evidence): ${JSON.stringify(question)}`
      : "";
  return `${PROMPT_TEMPLATE}${context}\nSOURCE RECORDS:\n${records.join("\n")}`;
}

export function parseExtractionJson(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_OUTPUT_BYTES)
    return null;
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/iu.exec(trimmed);
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed);
  } catch {
    return null;
  }
}

/** Optional operator-owned extraction model; never changes measurement provider. */
export function configuredExtractionModel(env = process.env) {
  const base = env.GEO_OBSERVATION_AI_BASE_URL;
  const key = env.GEO_OBSERVATION_AI_API_KEY;
  const model = env.GEO_OBSERVATION_AI_MODEL;
  if (!base || !key || !model) return null;
  try {
    const url = new URL(base);
    if (
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(url.hostname)
        )) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    return { base: base.replace(/\/+$/u, ""), key, model };
  } catch {
    return null;
  }
}

export async function invokeExtractionApi(
  prompt,
  { config = configuredExtractionModel(), signal, fetchImpl = fetch } = {},
) {
  if (!config || signal?.aborted) return null;
  try {
    const response = await fetchImpl(`${config.base}/chat/completions`, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        response_format: { type: "json_object" },
      }),
    });
    if (signal?.aborted || !response.ok || !response.body) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (signal?.aborted) {
          await reader.cancel();
          return null;
        }
        if (part.done) break;
        size += part.value.byteLength;
        if (size > MAX_OUTPUT_BYTES * 2) {
          await reader.cancel();
          return null;
        }
        chunks.push(Buffer.from(part.value));
      }
    } finally {
      reader.releaseLock();
    }
    const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const choice = result.choices?.[0];
    if (choice?.finish_reason !== "stop" || choice.message?.tool_calls?.length)
      return null;
    const extracted = parseExtractionJson(choice.message?.content);
    return extracted && !signal?.aborted
      ? {
          extracted,
          model: config.model,
          surface: "model_api",
          usage: result.usage,
        }
      : null;
  } catch {
    return null;
  }
}

/** AI interprets semantics; deterministic validation only establishes grounding. */
async function boundedRoute(invoke, { signal, deadlineAt, timeoutMs }) {
  const controller = new AbortController();
  const routeDeadline = Math.min(
    deadlineAt ?? Infinity,
    performance.now() + timeoutMs,
  );
  const timeoutCode = () =>
    signal?.aborted
      ? observationAbortCode(signal)
      : deadlineAt !== undefined && deadlineAt <= performance.now()
        ? "budget_exhausted"
        : "timeout";
  if (signal?.aborted || routeDeadline <= performance.now())
    return { timedOut: true, timeoutCode: timeoutCode() };
  let timer;
  let stop;
  const stopped = new Promise((resolve) => (stop = resolve));
  const abort = () => {
    controller.abort();
    stop({ timedOut: true, timeoutCode: timeoutCode() });
  };
  signal?.addEventListener("abort", abort, { once: true });
  const onTimeout = () => {
    // Timers can wake before the high-resolution deadline. Keep the original
    // budget and wait out the remainder rather than aborting/misclassifying it.
    const remaining = routeDeadline - performance.now();
    if (remaining > 0) {
      timer = setTimeout(onTimeout, Math.max(1, Math.ceil(remaining)));
      return;
    }
    abort();
  };
  timer = setTimeout(
    onTimeout,
    Math.max(1, Math.ceil(routeDeadline - performance.now())),
  );
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() =>
          invoke({
            signal: controller.signal,
            deadlineAt: routeDeadline,
          }),
        )
        .then((value) => ({ value, timedOut: false })),
      stopped,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    controller.abort();
  }
}

export async function interpretObservation(
  exchange,
  {
    provider,
    question,
    renderedText,
    browserExtract,
    apiExtract,
    getExtractionPolicy,
    // Environment credentials are a deliberately opt-in legacy route only.
    allowLegacyApi = process.env.GEO_OBSERVATION_AI_LEGACY_ENABLED === "true",
    signal,
    deadlineAt,
    browserTimeoutMs = 45_000,
    apiTimeoutMs = 60_000,
    policyTimeoutMs = 10_000,
    onDiagnostic,
    onEvidence,
  } = {},
) {
  if (
    ![browserTimeoutMs, apiTimeoutMs, policyTimeoutMs].every(
      (value) => Number.isFinite(value) && value > 0,
    ) ||
    (deadlineAt !== undefined && !Number.isFinite(deadlineAt))
  )
    return null;
  if (signal?.aborted) {
    reportObservationDiagnostic(
      onDiagnostic,
      "extraction_prompt",
      observationAbortCode(signal),
    );
    return null;
  }
  let document;
  let prompt;
  let sourceEvidence;
  try {
    document = observationDocument(exchange, renderedText);
    sourceEvidence = captureRecord(
      document,
      exchange?.received_at,
      exchange,
      provider,
    );
  } catch (error) {
    reportObservationDiagnostic(
      onDiagnostic,
      "capture",
      error?.message === "observation_input_too_large"
        ? "source_too_large"
        : "unexpected_exception",
    );
    return null;
  }
  // A caller that supplies this async hook must commit before it resolves.
  // The in-memory/final-response collector is not a durable receipt and does
  // not authorize remote cleanup. A rejected hook fails closed, without a
  // second provider submission.
  try {
    await onEvidence?.(sourceEvidence);
  } catch {
    reportObservationDiagnostic(
      onDiagnostic,
      "capture",
      "evidence_persist_failed",
    );
    return null;
  }
  // Prompt construction is independent of the durable source checkpoint.
  // A preparation failure must not discard already captured provider evidence.
  try {
    prompt = extractionPrompt(document, question);
  } catch {
    reportObservationDiagnostic(
      onDiagnostic,
      "extraction_prompt",
      "unexpected_exception",
    );
    return null;
  }
  const attempts = [];
  let policy;
  try {
    if (getExtractionPolicy) {
      const policyResult = await boundedRoute(getExtractionPolicy, {
        signal,
        deadlineAt,
        timeoutMs: policyTimeoutMs,
      });
      if (policyResult.timedOut) {
        reportObservationDiagnostic(
          onDiagnostic,
          "configuration",
          policyResult.timeoutCode === "timeout"
            ? "policy_timeout"
            : policyResult.timeoutCode,
        );
        return null;
      }
      policy = policyResult.value;
    }
  } catch (error) {
    const code = signal?.aborted
      ? observationAbortCode(signal)
      : deadlineAt !== undefined && deadlineAt <= performance.now()
        ? "budget_exhausted"
        : error?.name === "TimeoutError"
          ? "policy_timeout"
          : "unverified";
    reportObservationDiagnostic(onDiagnostic, "configuration", code);
    return null;
  }
  const configuredExtract =
    apiExtract ??
    (!getExtractionPolicy && allowLegacyApi ? invokeExtractionApi : undefined);
  for (const [route, invoke] of [
    [
      "signed_in_browser",
      policy?.prefer_connected_account === false ? undefined : browserExtract,
    ],
    ["configured_model_api", configuredExtract],
  ]) {
    if (!invoke || signal?.aborted) continue;
    let result;
    let timedOut = false;
    let evidenceOpen = true;
    const pendingEvidence = new Set();
    const persistRouteEvidence = (record) => {
      if (!evidenceOpen)
        return Promise.reject(new ObservationPersistenceError());
      const pending = Promise.resolve().then(() => onEvidence?.(record));
      pendingEvidence.add(pending);
      void pending.then(
        () => pendingEvidence.delete(pending),
        () => pendingEvidence.delete(pending),
      );
      return pending;
    };
    try {
      const attempted = await boundedRoute(
        (hooks) =>
          invoke(prompt, { ...hooks, onEvidence: persistRouteEvidence }),
        {
          signal,
          deadlineAt,
          timeoutMs:
            route === "signed_in_browser" ? browserTimeoutMs : apiTimeoutMs,
        },
      );
      timedOut = attempted.timedOut;
      result = attempted.value;
      // A timed-out page teardown must not starve the next route. An unresolved
      // durable checkpoint is different: stop, never race into another request.
      if (pendingEvidence.size) {
        reportObservationDiagnostic(
          onDiagnostic,
          "extraction",
          "budget_exhausted",
          route,
        );
        return null;
      }
    } catch (error) {
      if (error instanceof ObservationPersistenceError) {
        reportObservationDiagnostic(
          onDiagnostic,
          "extraction",
          "evidence_persist_failed",
          route,
        );
        return null;
      }
      reportObservationDiagnostic(
        onDiagnostic,
        "extraction",
        "unexpected_exception",
        route,
      );
      result = null;
    } finally {
      evidenceOpen = false;
    }
    // Durable enqueue is a terminal handoff, not a candidate to ground or a
    // failed route to retry. The worker owns all subsequent interpretation.
    if (
      route === "configured_model_api" &&
      result?.status === "extraction_pending"
    )
      return result;
    if (signal?.aborted) {
      reportObservationDiagnostic(
        onDiagnostic,
        "extraction",
        observationAbortCode(signal),
        route,
      );
      return null;
    }
    let grounded;
    let groundingReason = timedOut
      ? "timeout"
      : result
        ? "grounding_rejected"
        : "returned_none";
    try {
      grounded = result
        ? validateAiObservation(document, result.extracted, question)
        : null;
    } catch {
      reportObservationDiagnostic(
        onDiagnostic,
        "extraction",
        "unexpected_exception",
        route,
      );
      grounded = null;
    }
    if (grounded) groundingReason = "grounded";
    else if (result)
      groundingReason = observationRejectionReason(document, result.extracted);
    if (result) {
      const candidateEvidence = candidateRecord(result, route, groundingReason);
      if (candidateEvidence) {
        try {
          await onEvidence?.(candidateEvidence);
        } catch {
          reportObservationDiagnostic(
            onDiagnostic,
            "extraction",
            "evidence_persist_failed",
            route,
          );
          return null;
        }
      }
    }
    reportObservationDiagnostic(
      onDiagnostic,
      "extraction",
      groundingReason,
      route,
    );
    attempts.push({ route, status: grounded ? "grounded" : "unverified" });
    if (!grounded) continue;
    return {
      ...grounded,
      audit: {
        ...grounded.audit,
        kind: "observation_extraction",
        method: "llm_grounded",
        prompt_version: PROMPT_VERSION,
        model: result.model,
        surface: result.surface,
        ...(Number.isSafeInteger(
          result.config_version ?? policy?.config_version,
        )
          ? { config_version: result.config_version ?? policy.config_version }
          : {}),
        attempts,
        source_json: sourceEvidence.source_json,
        source_sha256: sourceEvidence.source_sha256,
        ...(["persisted", "unpersisted"].includes(
          result.ownership_receipt_status,
        )
          ? { ownership_receipt_status: result.ownership_receipt_status }
          : {}),
      },
    };
  }
  return null;
}

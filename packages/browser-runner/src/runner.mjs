import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { PROMPT_VERSION } from "./ai-observation-parser.mjs";
import { adapters as defaultAdapters } from "./adapters.mjs";
import { createLinuxDesktopRuntime } from "./interactive-desktop.mjs";
import { cleanupDiagnostic } from "./provider-conversation-cleanup.mjs";
import { providerCleanupAdapter } from "./provider-cleanup-registry.mjs";
import { providerCompletionRecoveryAdapter } from "./provider-completion-recovery.mjs";
import {
  stageRichPublication,
  executeAuthorizedRichPublication,
  RichPublicationError,
} from "./rich-publication.mjs";

const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const VIEWPORT = Object.freeze({ width: 1280, height: 800 });
const OPERATIONS = new Set([
  "publish",
  "measure",
  "lookup",
  "withdraw",
  "rich_publish",
]);
const JSON_OPERATIONS = new Set(["publish", "measure", "lookup", "withdraw"]);
const BROWSER_CHANNELS = new Set(["chromium", "chrome", "msedge"]);
const STATUSES = new Set([
  "unsupported",
  "login_required",
  "challenge",
  "unknown",
  "completed",
]);
// Match the existing page-navigation budget, within the gateway's 60s request
// timeout. Website-managed renewal can finish after initial DOM hydration.
const BROWSER_READINESS_TIMEOUT_MS = 30_000;
const RESTORED_KIMI_IDENTITY_WAIT_MS = BROWSER_READINESS_TIMEOUT_MS;

export class RunnerError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fields(value, permitted) {
  return (
    object(value) &&
    Object.keys(value).every((field) => permitted.includes(field))
  );
}

function validId(value) {
  return typeof value === "string" && ID.test(value);
}

function parseBrowserChannel(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !BROWSER_CHANNELS.has(value)) {
    throw new Error("invalid_browser_channel");
  }
  return value;
}

function parseProxy(proxy) {
  if (proxy === undefined) return undefined;
  if (
    !fields(proxy, ["server", "username", "password"]) ||
    typeof proxy.server !== "string" ||
    !/^(https?:\/\/|socks5:\/\/)[^\s]+$/.test(proxy.server) ||
    (proxy.username !== undefined && typeof proxy.username !== "string") ||
    (proxy.password !== undefined && typeof proxy.password !== "string")
  ) {
    throw new RunnerError(400, "invalid_proxy");
  }
  return proxy;
}

function parseState(state) {
  if (state === undefined) return undefined;
  // Playwright accepts a JSON object here. Never accept a filename/URL from callers.
  if (
    !fields(state, ["cookies", "origins"]) ||
    !Array.isArray(state.cookies) ||
    !Array.isArray(state.origins)
  ) {
    throw new RunnerError(400, "invalid_storage_state");
  }
  return state;
}

function validateIdentity(identity) {
  return (
    fields(identity, ["platform_account_id", "display_name", "avatar_url"]) &&
    typeof identity.platform_account_id === "string" &&
    identity.platform_account_id.length > 0 &&
    typeof identity.display_name === "string" &&
    identity.display_name.length > 0 &&
    (identity.avatar_url === undefined ||
      typeof identity.avatar_url === "string")
  );
}

function isChallenge(page) {
  // Only use a conservative signal. Do not automate challenge solving.
  return /\/(captcha|challenge|verify)(\/|[?#]|$)/i.test(
    new URL(page.url()).pathname,
  );
}

export function stampTerminalObservation(outcome, observedAt) {
  // This is the time the live attempt settled as unknown, not proof that a
  // source was captured or the operation succeeded. Never replace source time.
  if (
    outcome.provenance !== "live" ||
    outcome.status !== "unknown" ||
    outcome.occurred_at !== undefined
  )
    return outcome;
  return { ...outcome, occurred_at: new Date(observedAt).toISOString() };
}

export function createRunner(options = {}) {
  const {
    browserType = chromium,
    browserChannel = process.env.GEO_BROWSER_CHANNEL,
    interactiveRuntime = process.env.GEO_BROWSER_INTERACTIVE_RUNTIME,
    desktopRuntime,
    restoredKimiIdentityWaitMs = RESTORED_KIMI_IDENTITY_WAIT_MS,
    sessionIdleMs = 15 * 60_000,
    executionRetentionMs = 5 * 60_000,
    executionTimeoutMs = 120_000,
    measurementExecutionTimeoutMs = 240_000,
    measurementSourceTimeoutMs = 120_000,
    maintenanceIntervalMs = 30_000,
    clock = () => Date.now(),
  } = options;
  // Only the installed browser and adapters are a live execution path. Tests
  // and other injected components cannot upgrade their own receipt provenance.
  const injected =
    Object.hasOwn(options, "platformAdapters") ||
    Object.hasOwn(options, "browserType");
  const provenance = injected ? "fixture" : "live";
  const platformAdapters =
    injected && Object.hasOwn(options, "platformAdapters")
      ? options.platformAdapters
      : defaultAdapters;
  const selectedBrowserChannel = parseBrowserChannel(browserChannel);
  if (interactiveRuntime !== undefined && interactiveRuntime !== "linux-vnc")
    throw new Error("invalid_interactive_runtime");
  const desktop =
    interactiveRuntime === "linux-vnc"
      ? (desktopRuntime ?? createLinuxDesktopRuntime())
      : null;
  if (
    ![
      sessionIdleMs,
      executionRetentionMs,
      executionTimeoutMs,
      measurementExecutionTimeoutMs,
      measurementSourceTimeoutMs,
      maintenanceIntervalMs,
      restoredKimiIdentityWaitMs,
    ].every((value) => Number.isFinite(value) && value > 0) ||
    restoredKimiIdentityWaitMs > RESTORED_KIMI_IDENTITY_WAIT_MS
  ) {
    throw new Error("invalid_runner_retention");
  }
  const sessions = new Map();
  const generation = randomUUID();
  // Retain fences for this runner generation, including never-started IDs.
  // This grows with closed IDs and is intentionally not TTL-reaped: eviction
  // could resurrect delayed starts. Restart/other replicas are not covered.
  const disposedIds = new Set();
  const executions = new Map();
  let browserPromise;
  let reapingPromise;
  let shuttingDown = false;

  function dispose(record) {
    record.lifetime.abort();
    for (const client of record.desktopClients) client.terminate();
    record.desktopClients.clear();
    return record.desktop ? record.desktop.close() : record.context?.close();
  }

  function closeRecord(id, record) {
    disposedIds.add(id);
    if (record.disposed) return Promise.resolve();
    record.closing = true;
    record.lifetime.abort();
    if (!record.closePromise) {
      record.closePromise = (async () => {
        // Resource acquisition can materialize a late context. Navigation and
        // identity probes cannot: close their context to interrupt them rather
        // than waiting for a probe that itself needs disposal to settle.
        await record.acquired;
        await dispose(record);
        record.disposed = true;
        if (sessions.get(id) === record) sessions.delete(id);
      })().finally(() => {
        // Failed disposal must remain addressable, and a subsequent DELETE
        // must retry the actual resource rather than report it absent.
        record.closePromise = undefined;
      });
    }
    return record.closePromise;
  }

  function capabilities() {
    return {
      connectors: Object.entries(platformAdapters)
        .filter(
          ([platform, adapter]) =>
            /^[a-z][a-z0-9_]{0,63}$/.test(platform) &&
            adapter &&
            typeof adapter.connectorVersion === "string" &&
            adapter.connectorVersion.length > 0 &&
            adapter.connectorVersion.length <= 100 &&
            Array.isArray(adapter.operations) &&
            adapter.operations.every((operation) => OPERATIONS.has(operation)),
        )
        .flatMap(([platform, adapter]) =>
          Object.entries(
            adapter.placements ?? {
              primary: { operations: adapter.operations },
            },
          )
            .filter(
              ([slot, placement]) =>
                /^[a-z][a-z0-9_]{0,63}$/.test(slot) &&
                Array.isArray(placement?.operations) &&
                placement.operations.every((operation) =>
                  OPERATIONS.has(operation),
                ),
            )
            .map(([slot, placement]) => ({
              platform,
              placement_slot: slot,
              connector_version: adapter.connectorVersion,
              model_discovery_supported:
                typeof adapter.inspectMeasurementOptions === "function",
              operations: placement.operations.filter(
                (operation) =>
                  operation !== "rich_publish" ||
                  typeof adapter.executeRich === "function",
              ),
              // Presence in a deployed runner is not live account verification.
              verified: false,
              ...(typeof adapter.loginEntryAvailable === "boolean"
                ? { login_entry_available: adapter.loginEntryAvailable }
                : {}),
              ...(typeof adapter.loginSupported === "boolean"
                ? { login_supported: adapter.loginSupported }
                : {}),
            })),
        ),
    };
  }

  async function browser() {
    if (!browserPromise) {
      browserPromise = browserType
        .launch({
          headless: true,
          ...(selectedBrowserChannel
            ? { channel: selectedBrowserChannel }
            : {}),
        })
        .catch((error) => {
          browserPromise = undefined;
          throw error;
        });
    }
    return browserPromise;
  }

  function session(id) {
    const found = sessions.get(id);
    if (!found) throw new RunnerError(404, "session_not_found");
    if (found.closing) throw new RunnerError(409, "session_closing");
    if (found.starting) throw new RunnerError(409, "session_starting");
    if (
      found.desktop?.closed ||
      (!found.busy && clock() - found.lastTouched >= sessionIdleMs)
    ) {
      void closeRecord(id, found).catch(() => {});
      throw new RunnerError(409, "session_closing");
    }
    found.lastTouched = clock();
    return found;
  }

  async function reap() {
    if (reapingPromise) return reapingPromise;
    reapingPromise = (async () => {
      const now = clock();
      const expired = [];
      for (const [id, record] of sessions) {
        if (
          record.closing ||
          (!record.starting &&
            (record.desktop?.closed ||
              (!record.busy && now - record.lastTouched >= sessionIdleMs)))
        ) {
          expired.push(closeRecord(id, record));
        }
      }
      for (const [id, entry] of executions) {
        if (
          entry.settledAt !== null &&
          now - entry.settledAt >= executionRetentionMs
        ) {
          executions.delete(id);
        }
      }
      await Promise.allSettled(expired);
    })();
    try {
      await reapingPromise;
    } finally {
      reapingPromise = undefined;
    }
  }
  const maintenance = setInterval(() => {
    void reap().catch(() => {});
  }, maintenanceIntervalMs);
  maintenance.unref?.();

  async function phase(record) {
    if (isChallenge(record.page)) return "challenge";
    if (!record.identity) {
      let identity;
      try {
        identity = await record.adapter.identify(record.page);
      } catch {
        // An identity probe failure never proves account connection.
        return "login_required";
      }
      if (validateIdentity(identity)) record.identity = identity;
    }
    return record.identity
      ? record.completed
        ? "connected"
        : "ready_to_complete"
      : "login_required";
  }

  async function create(input) {
    if (
      !fields(input, [
        "session_id",
        "platform",
        "storage_state",
        "proxy",
        "expected_generation",
      ]) ||
      !validId(input.session_id) ||
      typeof input.platform !== "string"
    ) {
      throw new RunnerError(400, "invalid_session");
    }
    if (Object.hasOwn(input, "expected_generation"))
      requireGeneration(input.expected_generation);
    const adapter = platformAdapters[input.platform];
    if (!adapter) throw new RunnerError(400, "unsupported_platform");
    if (shuttingDown) throw new RunnerError(503, "runner_unavailable");
    if (sessions.has(input.session_id)) {
      throw new RunnerError(409, "session_exists");
    }
    if (disposedIds.has(input.session_id))
      throw new RunnerError(409, "session_disposed");
    const proxy = parseProxy(input.proxy);
    const storageState = parseState(input.storage_state);
    if (!desktop && !storageState) {
      throw new RunnerError(503, "browser_login_runtime_missing");
    }
    const acquisition = Promise.withResolvers();
    const record = {
      platform: input.platform,
      adapter,
      connectorVersion: adapter.connectorVersion,
      desktopClients: new Set(),
      proxy,
      restoredKimi: input.platform === "kimi" && !!storageState,
      lifetime: new AbortController(),
      identity: null,
      completed: false,
      busy: false,
      starting: true,
      closing: false,
      acquired: acquisition.promise,
      lastTouched: clock(),
    };
    sessions.set(input.session_id, record);
    const work = (async () => {
      let context;
      let desktopSession;
      let page;
      if (desktop && !storageState) {
        desktopSession = await desktop.open({
          browserType,
          browserChannel: selectedBrowserChannel,
          proxy,
          storageState,
          viewport: VIEWPORT,
          onSession: (resource) => {
            record.desktop = resource;
          },
          onAcquired: () => acquisition.resolve(),
        });
        record.desktop = desktopSession;
        ({ context, page } = desktopSession);
        acquisition.resolve();
      } else {
        context = await (
          await browser()
        ).newContext({
          viewport: VIEWPORT,
          ...(proxy ? { proxy } : {}),
          ...(storageState ? { storageState } : {}),
        });
        record.context = context;
        acquisition.resolve();
        if (record.closing) throw new RunnerError(409, "session_closing");
        page = await context.newPage();
      }
      record.context = context;
      record.page = page;
      if (record.closing) throw new RunnerError(409, "session_closing");
      // The caller cannot provide navigation targets. OAuth redirects, if any,
      // are handled by the platform's own UI in this isolated context.
      await page.goto(adapter.entry, {
        waitUntil: "domcontentloaded",
        timeout: BROWSER_READINESS_TIMEOUT_MS,
      });
      if (record.closing) throw new RunnerError(409, "session_closing");
      // A new desktop is useful before account discovery finishes. Identity
      // remains unverified until status/completion; restored sessions still
      // perform their existing identity probe.
      const result = {
        session_id: input.session_id,
        ...(Object.hasOwn(input, "expected_generation") ? { generation } : {}),
        phase: desktopSession ? "login_required" : await phase(record),
      };
      if (record.closing) throw new RunnerError(409, "session_closing");
      return result;
    })();
    try {
      return await work;
    } catch (error) {
      acquisition.resolve();
      await closeRecord(input.session_id, record);
      throw error;
    } finally {
      record.starting = false;
    }
  }

  async function restoredIdentityProbe(record, deadline) {
    const { signal } = record.lifetime;
    if (signal.aborted) throw new RunnerError(404, "session_not_found");
    let timer;
    let onAbort;
    const interrupted = new Promise((_, reject) => {
      onAbort = () => reject(new RunnerError(404, "session_not_found"));
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(
        () => reject(new RunnerError(503, "identity_probe_timeout")),
        Math.max(1, deadline - performance.now()),
      );
    });
    try {
      // A hung/failed browser probe is infrastructure failure, not proof that
      // credentials expired. Never retry exceptions or invoke token APIs.
      return await Promise.race([
        record.adapter.identify(record.page),
        interrupted,
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function identityForCompletion(record) {
    // Restored Kimi storage may need the website's hydration/refresh before
    // its saved access token verifies. Wait only for a missing identity, on
    // the existing page, regardless of the runner's desktop/headless mode.
    const deadline = performance.now() + restoredKimiIdentityWaitMs;
    for (;;) {
      if (isChallenge(record.page)) throw new RunnerError(409, "challenge");
      const identity = record.restoredKimi
        ? await restoredIdentityProbe(record, deadline)
        : await record.adapter.identify(record.page);
      if (validateIdentity(identity)) {
        if (
          record.identity &&
          record.identity.platform_account_id !== identity.platform_account_id
        )
          throw new RunnerError(409, "account_mismatch");
        return identity;
      }
      if (!record.restoredKimi) throw new RunnerError(409, "login_required");
      // The adapter's missing-identity result can also mean a failed request
      // or unfinished website renewal. A deadline cannot prove login expiry.
      if (performance.now() >= deadline)
        throw new RunnerError(503, "identity_not_ready");
      try {
        await delay(
          Math.min(250, Math.max(1, deadline - performance.now())),
          undefined,
          {
            signal: record.lifetime.signal,
          },
        );
      } catch (error) {
        if (record.lifetime.signal.aborted)
          throw new RunnerError(404, "session_not_found");
        throw error;
      }
    }
  }

  async function complete(id) {
    const record = session(id);
    if (record.busy) throw new RunnerError(409, "session_busy");
    if (record.desktop) {
      // Disconnect remote input before saving state, then recheck identity
      // after input is no longer possible.
      record.busy = true;
      let revokingInput = false;
      try {
        const identity = await identityForCompletion(record);
        revokingInput = true;
        for (const client of record.desktopClients) client.terminate();
        record.desktopClients.clear();
        await record.desktop.closeInput();
        const finalIdentity = await record.adapter.identify(record.page);
        if (
          !validateIdentity(finalIdentity) ||
          finalIdentity.platform_account_id !== identity.platform_account_id
        )
          throw new RunnerError(409, "account_mismatch");
        const storage_state = await record.context.storageState();
        record.identity = finalIdentity;
        record.completed = true;
        return { identity: finalIdentity, storage_state };
      } catch (error) {
        // An ordinary incomplete-login probe must not strand the user.
        if (revokingInput || record.desktop.closed) {
          await closeRecord(id, record).catch(() => {});
        }
        throw error;
      } finally {
        record.busy = false;
      }
    }
    // A restored headless session uses the same bounded readiness path above.
    if (record.restoredKimi) record.busy = true;
    try {
      const identity = await identityForCompletion(record);
      record.identity = identity;
      record.completed = true;
      return { identity, storage_state: await record.context.storageState() };
    } finally {
      if (record.restoredKimi) record.busy = false;
    }
  }

  // Trusted gateway only. Never serialize this value in runner HTTP responses.
  function desktopEndpoint(id) {
    const record = session(id);
    if (!record.desktop || record.completed || record.busy)
      throw new RunnerError(409, "desktop_unavailable");
    try {
      return record.desktop.endpoint();
    } catch {
      throw new RunnerError(409, "desktop_unavailable");
    }
  }

  function attachDesktopClient(id, client) {
    const endpoint = desktopEndpoint(id);
    const record = session(id);
    record.desktopClients.add(client);
    client.once("close", () => record.desktopClients.delete(client));
    return endpoint;
  }

  async function status(id) {
    const record = session(id);
    return {
      phase: await phase(record),
      ...(record.identity ? { identity: record.identity } : {}),
    };
  }

  async function measurementOptions(id) {
    const record = session(id);
    if (record.busy) throw new RunnerError(409, "session_busy");
    if (!record.completed) throw new RunnerError(409, "login_required");
    if (typeof record.adapter.inspectMeasurementOptions !== "function")
      throw new RunnerError(422, "measurement_options_unavailable");
    record.busy = true;
    try {
      const identity = await record.adapter.identify(record.page);
      if (!validateIdentity(identity))
        throw new RunnerError(503, "identity_not_ready");
      if (identity.platform_account_id !== record.identity.platform_account_id)
        throw new RunnerError(409, "account_mismatch");
      const result = await record.adapter.inspectMeasurementOptions(
        record.page,
        { expectedAccountId: record.identity.platform_account_id },
      );
      if (!result)
        throw new RunnerError(422, "measurement_options_unavailable");
      return result;
    } finally {
      record.busy = false;
    }
  }

  async function execute(input, persistCapture, observationAi) {
    if (
      !fields(input, [
        "execution_id",
        "session_id",
        "operation",
        "payload",
        "source_capture_ticket",
      ]) ||
      !validId(input.execution_id) ||
      !validId(input.session_id) ||
      !JSON_OPERATIONS.has(input.operation) ||
      !object(input.payload) ||
      (input.source_capture_ticket !== undefined &&
        (input.operation !== "measure" ||
          typeof input.source_capture_ticket !== "string" ||
          !/^[0-9a-f]{2,4096}$/.test(input.source_capture_ticket)))
    ) {
      throw new RunnerError(400, "invalid_execution");
    }
    // Do not retain plaintext content in the in-process duplicate cache.
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const previous = executions.get(input.execution_id);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new RunnerError(409, "execution_conflict");
      return previous.promise;
    }
    const record = session(input.session_id);
    const hostReceipt = {
      execution_id: input.execution_id,
      provenance,
      ...(typeof record.connectorVersion === "string"
        ? { connector_version: record.connectorVersion }
        : {}),
    };
    if (!record.completed) throw new RunnerError(409, "login_required");
    if (input.source_capture_ticket !== undefined && !persistCapture)
      return {
        status: "unsupported",
        reason: "observation_capture_unavailable",
        evidence: [],
        ...hostReceipt,
      };
    const placementSlot =
      input.payload.placement_slot === undefined
        ? "primary"
        : input.payload.placement_slot;
    const placementOperations =
      typeof placementSlot !== "string"
        ? []
        : record.adapter.placements
          ? Object.hasOwn(record.adapter.placements, placementSlot)
            ? record.adapter.placements[placementSlot].operations
            : []
          : placementSlot === "primary"
            ? record.adapter.operations
            : [];
    if (!placementOperations?.includes(input.operation)) {
      return {
        status: "unsupported",
        reason: "operation_not_supported",
        evidence: [],
        ...hostReceipt,
      };
    }
    if (record.busy) throw new RunnerError(409, "session_busy");
    if (isChallenge(record.page)) {
      return {
        status: "challenge",
        evidence: [],
        ...hostReceipt,
      };
    }
    // Reserve this context before the asynchronous identity probe; otherwise
    // two different execution IDs can both pass the busy check and submit.
    record.busy = true;
    const entry = { fingerprint, promise: null, settledAt: null };
    const promise = (async () => {
      const deadline = Symbol("execution_deadline");
      const startedAt = performance.now();
      const timeoutMs =
        input.operation === "measure"
          ? measurementExecutionTimeoutMs
          : executionTimeoutMs;
      const deadlineAt = startedAt + timeoutMs;
      const sourceDeadlineAt =
        input.operation === "measure"
          ? Math.min(deadlineAt, startedAt + measurementSourceTimeoutMs)
          : undefined;
      const controller = new AbortController();
      let timer;
      const timeout = new Promise((resolve) => {
        const expire = () => {
          const remaining = deadlineAt - performance.now();
          if (remaining > 0) {
            // Node timers may fire just before a fractional monotonic deadline.
            timer = setTimeout(expire, Math.ceil(remaining));
            return;
          }
          controller.abort();
          resolve(deadline);
        };
        timer = setTimeout(expire, timeoutMs);
      });
      function timedOut() {
        // The external side effect may have happened. Closing this browser
        // context prevents a stalled adapter from issuing later actions;
        // Rust must reconcile before any new attempt.
        void closeRecord(input.session_id, record).catch(() => {});
        return {
          status: "unknown",
          reason: "execution_deadline",
          evidence: [],
          ...hostReceipt,
        };
      }
      try {
        const currentIdentity = await Promise.race([
          record.adapter.identify(record.page).catch(() => null),
          timeout,
        ]);
        if (currentIdentity === deadline) return timedOut();
        if (
          !validateIdentity(currentIdentity) ||
          currentIdentity.platform_account_id !==
            record.identity.platform_account_id
        ) {
          return {
            status: "login_required",
            reason: "account_identity_unverified",
            evidence: [],
            ...hostReceipt,
          };
        }
        // Adapters own fixed, typed platform actions; user payload is never script
        // or navigation, and adapter evidence must not be inferred from click success.
        let sourceReceipt = null;
        let sourceDigest = null;
        let sourceOwnership = null;
        let extractionOwnership = null;
        let candidateOrdinal = 0;
        function captureReceipt(receipt) {
          if (
            !receipt ||
            receipt.schema_version !== 1 ||
            !UUID.test(receipt.capture_id) ||
            !SHA256.test(receipt.digest_sha256) ||
            typeof receipt.stored_at !== "string" ||
            !Number.isFinite(Date.parse(receipt.stored_at))
          )
            throw new Error("capture_receipt_invalid");
          return receipt;
        }
        const captureHooks =
          input.source_capture_ticket === undefined
            ? {}
            : {
                async getExtractionPolicy({ signal } = {}) {
                  if (!sourceReceipt || !observationAi?.policy)
                    throw new Error("observation_policy_unavailable");
                  const policy = await observationAi.policy(
                    {
                      schema_version: 1,
                      capture_ticket: input.source_capture_ticket,
                      source_capture_id: sourceReceipt.capture_id,
                      source_sha256: sourceDigest,
                    },
                    { signal },
                  );
                  if (
                    typeof policy?.prefer_connected_account !== "boolean" ||
                    !Number.isSafeInteger(policy.config_version) ||
                    policy.config_version < 0
                  )
                    throw new Error("observation_policy_invalid");
                  return policy;
                },
                async apiExtract(_prompt, { signal, deadlineAt } = {}) {
                  if (!sourceReceipt || !observationAi?.extract) return null;
                  if (signal?.aborted || deadlineAt <= performance.now())
                    return null;
                  const result = await observationAi.extract(
                    {
                      schema_version: 1,
                      prompt_version: PROMPT_VERSION,
                      capture_ticket: input.source_capture_ticket,
                      source_capture_id: sourceReceipt.capture_id,
                      source_sha256: sourceDigest,
                    },
                    { signal },
                  );
                  if (
                    result?.status !== "accepted" ||
                    typeof result.intent_id !== "string" ||
                    !UUID.test(result.intent_id) ||
                    Object.keys(result).some(
                      (key) => !["status", "intent_id"].includes(key),
                    )
                  )
                    return null;
                  return {
                    status: "extraction_pending",
                    intent_id: result.intent_id,
                  };
                },
                onConversationCaptured(receipt) {
                  if (
                    ((receipt?.purpose === "measurement" &&
                      receipt.provider === record.platform) ||
                      (receipt?.purpose === "extraction" &&
                        receipt.provider === "kimi")) &&
                    validId(receipt.external_conversation_id)
                  ) {
                    if (receipt.purpose === "measurement")
                      sourceOwnership = receipt;
                    else extractionOwnership = receipt;
                  }
                  // Identification is not a durable write. The evidence
                  // callback below must commit before any capture is acknowledged.
                  return { durable: false };
                },
                async onEvidence(evidence) {
                  if (
                    evidence?.kind !== "observation_capture" ||
                    evidence.schema_version !== "geo.observation.capture.v1"
                  )
                    throw new Error("capture_evidence_invalid");
                  if (evidence.phase === "source") {
                    if (
                      sourceReceipt ||
                      typeof evidence.source_json !== "string" ||
                      !SHA256.test(evidence.source_sha256) ||
                      createHash("sha256")
                        .update(evidence.source_json)
                        .digest("hex") !== evidence.source_sha256
                    )
                      throw new Error("source_capture_invalid");
                    const body = {
                      schema_version: 1,
                      capture_ticket: input.source_capture_ticket,
                      ordinal: 0,
                      observed_at:
                        evidence.observed_at ?? new Date(clock()).toISOString(),
                      snapshot: {
                        phase: "source",
                        source_json: evidence.source_json,
                        source_sha256: evidence.source_sha256,
                      },
                      ...(sourceOwnership
                        ? {
                            owned_conversation: {
                              provider: sourceOwnership.provider,
                              external_conversation_id:
                                sourceOwnership.external_conversation_id,
                              purpose: "measurement",
                              correlation: "create_response",
                            },
                            ...(evidence.completion === undefined
                              ? {}
                              : { completion: evidence.completion }),
                          }
                        : {}),
                    };
                    sourceReceipt = captureReceipt(await persistCapture(body));
                    sourceDigest = evidence.source_sha256;
                    return body.owned_conversation
                      ? {
                          durable: true,
                          owned_conversation: body.owned_conversation,
                        }
                      : { durable: false };
                  } else if (evidence.phase === "extraction") {
                    if (!sourceReceipt) throw new Error("source_not_persisted");
                    if (
                      typeof evidence.source_json !== "string" ||
                      Buffer.byteLength(evidence.source_json, "utf8") >
                        750_000 ||
                      !SHA256.test(evidence.source_sha256) ||
                      createHash("sha256")
                        .update(evidence.source_json)
                        .digest("hex") !== evidence.source_sha256
                    )
                      throw new Error("extraction_capture_invalid");
                    captureReceipt(
                      await persistCapture({
                        schema_version: 1,
                        capture_ticket: input.source_capture_ticket,
                        ordinal: ++candidateOrdinal,
                        observed_at:
                          evidence.observed_at ??
                          new Date(clock()).toISOString(),
                        snapshot: {
                          phase: "extraction",
                          source_capture_id: sourceReceipt.capture_id,
                          source_json: evidence.source_json,
                          source_sha256: evidence.source_sha256,
                        },
                        ...(extractionOwnership
                          ? {
                              owned_conversation: {
                                provider: extractionOwnership.provider,
                                external_conversation_id:
                                  extractionOwnership.external_conversation_id,
                                purpose: "extraction",
                                correlation: "create_response",
                              },
                              ...(evidence.completion === undefined
                                ? {}
                                : { completion: evidence.completion }),
                            }
                          : {}),
                      }),
                    );
                  } else if (evidence.phase === "candidate") {
                    if (!sourceReceipt) throw new Error("source_not_persisted");
                    if (typeof evidence.candidate_json !== "string") return;
                    if (
                      !SHA256.test(evidence.candidate_sha256) ||
                      createHash("sha256")
                        .update(evidence.candidate_json)
                        .digest("hex") !== evidence.candidate_sha256
                    )
                      throw new Error("candidate_capture_invalid");
                    const ordinal = ++candidateOrdinal;
                    const body = {
                      schema_version: 1,
                      capture_ticket: input.source_capture_ticket,
                      ordinal,
                      observed_at: new Date(clock()).toISOString(),
                      snapshot: {
                        phase: "candidate",
                        source_capture_id: sourceReceipt.capture_id,
                        route: evidence.route,
                        candidate_json: evidence.candidate_json,
                        candidate_sha256: evidence.candidate_sha256,
                        grounding_reason: evidence.grounding_reason ?? null,
                      },
                      ...(evidence.route === "signed_in_browser" &&
                      extractionOwnership
                        ? {
                            owned_conversation: {
                              provider: extractionOwnership.provider,
                              external_conversation_id:
                                extractionOwnership.external_conversation_id,
                              purpose: "extraction",
                              correlation: "create_response",
                            },
                          }
                        : {}),
                    };
                    captureReceipt(await persistCapture(body));
                  } else {
                    throw new Error("capture_phase_invalid");
                  }
                },
              };
        const outcome = await Promise.race([
          record.adapter.execute(record.page, input.operation, input.payload, {
            proxy: record.proxy,
            expectedAccountId: record.identity.platform_account_id,
            deadlineAt,
            sourceDeadlineAt,
            signal: controller.signal,
            ...captureHooks,
          }),
          timeout,
        ]);
        if (outcome === deadline) return timedOut();
        if (
          !object(outcome) ||
          !STATUSES.has(outcome.status) ||
          !Array.isArray(outcome.evidence)
        ) {
          throw new Error("invalid_adapter_outcome");
        }
        if (
          input.source_capture_ticket !== undefined &&
          outcome.status === "completed" &&
          !sourceReceipt
        )
          return {
            status: "unknown",
            reason: "observation_capture_missing",
            evidence: [],
            ...hostReceipt,
          };
        // Adapter observations may describe a result, but cannot assert
        // whether the runner was live or which connector version was loaded.
        const {
          execution_id: _executionId,
          connector_version: _connectorVersion,
          provenance: _provenance,
          fixture: _fixture,
          ...observation
        } = outcome;
        return { ...observation, ...hostReceipt };
      } catch {
        // A timeout or crash after submit can be an external success. Rust must
        // reconcile an unknown result; this service cannot safely retry it.
        return {
          status: "unknown",
          evidence: [],
          ...hostReceipt,
        };
      } finally {
        clearTimeout(timer);
        record.busy = false;
        record.lastTouched = clock();
        entry.settledAt = clock();
      }
    })().then((outcome) => stampTerminalObservation(outcome, clock()));
    entry.promise = promise;
    executions.set(input.execution_id, entry);
    return promise;
  }

  async function executeRich(sessionId, input, media, authorize) {
    if (
      !UUID.test(sessionId) ||
      !fields(input, [
        "schema_version",
        "execution_id",
        "attempt_id",
        "callback_ticket",
        "variant",
        "payload",
      ]) ||
      input.schema_version !== 1 ||
      !validId(input.execution_id) ||
      !UUID.test(input.attempt_id) ||
      typeof input.callback_ticket !== "string" ||
      !/^[0-9a-f]{2,4096}$/.test(input.callback_ticket) ||
      !object(input.variant) ||
      !object(input.payload) ||
      !Array.isArray(media)
    )
      throw new RunnerError(400, "invalid_rich_execution");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(input))
      .update(
        JSON.stringify(
          media.map(({ object_id, object_version, sha256 }) => [
            object_id,
            object_version,
            sha256,
          ]),
        ),
      )
      .digest("hex");
    const previous = executions.get(input.execution_id);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new RunnerError(409, "execution_conflict");
      return previous.promise;
    }
    const record = session(sessionId);
    const hostReceipt = {
      execution_id: input.execution_id,
      provenance,
      ...(typeof record.connectorVersion === "string"
        ? { connector_version: record.connectorVersion }
        : {}),
    };
    if (!record.completed) throw new RunnerError(409, "login_required");
    if (
      !record.adapter.operations?.includes("rich_publish") ||
      typeof record.adapter.executeRich !== "function" ||
      typeof authorize !== "function"
    )
      return {
        status: "unsupported",
        reason: "rich_publication_unavailable",
        evidence: [],
        ...hostReceipt,
      };
    if (record.busy) throw new RunnerError(409, "session_busy");
    if (isChallenge(record.page))
      return { status: "challenge", evidence: [], ...hostReceipt };
    let stage;
    try {
      stage = stageRichPublication(input.payload, media, input.variant);
    } catch (error) {
      if (error instanceof RichPublicationError)
        throw new RunnerError(
          error.code === "rich_payload_too_large" ? 413 : 400,
          error.code,
        );
      throw error;
    }
    record.busy = true;
    const entry = { fingerprint, promise: null, settledAt: null };
    const promise = (async () => {
      const deadline = Symbol("execution_deadline");
      const deadlineAt = performance.now() + executionTimeoutMs;
      const controller = new AbortController();
      let timer;
      const timeout = new Promise((resolve) => {
        const expire = () => {
          const remaining = deadlineAt - performance.now();
          if (remaining > 0) {
            timer = setTimeout(expire, Math.ceil(remaining));
            return;
          }
          controller.abort();
          resolve(deadline);
        };
        timer = setTimeout(expire, executionTimeoutMs);
      });
      const unknown = (reason) => {
        void closeRecord(sessionId, record).catch(() => {});
        return { status: "unknown", reason, evidence: [], ...hostReceipt };
      };
      try {
        const identity = await Promise.race([
          record.adapter.identify(record.page).catch(() => null),
          timeout,
        ]);
        if (identity === deadline) return unknown("execution_deadline");
        if (
          !validateIdentity(identity) ||
          identity.platform_account_id !== record.identity.platform_account_id
        )
          return {
            status: "login_required",
            reason: "account_identity_unverified",
            evidence: [],
            ...hostReceipt,
          };
        const outcome = await Promise.race([
          executeAuthorizedRichPublication(stage, {
            expected: {
              attempt_id: input.attempt_id,
              runner_session_id: sessionId,
              payload_hash: input.variant.payload_hash,
            },
            authorize: () =>
              authorize({
                schema_version: 1,
                callback_ticket: input.callback_ticket,
                attempt_id: input.attempt_id,
                runner_session_id: sessionId,
                payload_hash: input.variant.payload_hash,
              }),
            upload: (payload, bytes) =>
              record.adapter.executeRich(record.page, payload, bytes, {
                proxy: record.proxy,
                expectedAccountId: record.identity.platform_account_id,
                deadlineAt,
                signal: controller.signal,
              }),
          }),
          timeout,
        ]);
        if (outcome === deadline) return unknown("execution_deadline");
        if (
          !object(outcome) ||
          !STATUSES.has(outcome.status) ||
          !Array.isArray(outcome.evidence)
        )
          throw new Error("invalid_adapter_outcome");
        const {
          execution_id: _executionId,
          connector_version: _connectorVersion,
          provenance: _provenance,
          fixture: _fixture,
          ...observation
        } = outcome;
        // A fixture editor can exercise bytes and authorization, but no
        // installed adapter has rich public-structure/image readback proof.
        if (observation.status === "completed")
          return {
            status: "unknown",
            reason: "rich_public_readback_unavailable",
            evidence: [],
            ...hostReceipt,
          };
        return { ...observation, ...hostReceipt };
      } catch (error) {
        if (error instanceof RichPublicationError) {
          if (error.code === "send_authorization_denied")
            return {
              status: "unsupported",
              reason: "send_authorization_denied",
              evidence: [],
              ...hostReceipt,
            };
          return unknown(error.code);
        }
        return unknown("rich_execution_unknown");
      } finally {
        clearTimeout(timer);
        record.busy = false;
        record.lastTouched = clock();
        entry.settledAt = clock();
      }
    })();
    entry.promise = promise;
    executions.set(input.execution_id, entry);
    return promise;
  }

  async function recoverConversationCompletion(sessionId, input) {
    if (
      !validId(sessionId) ||
      !fields(input, [
        "execution_id",
        "expected_identity",
        "external_conversation_id",
        "source_capture_id",
        "source_json",
        "source_sha256",
        "source_receipt_sha256",
      ]) ||
      typeof input.execution_id !== "string" ||
      !UUID.test(input.execution_id) ||
      typeof input.source_capture_id !== "string" ||
      !UUID.test(input.source_capture_id) ||
      typeof input.source_json !== "string" ||
      !input.source_json.length ||
      Buffer.byteLength(input.source_json, "utf8") > 750_000 ||
      typeof input.source_sha256 !== "string" ||
      !SHA256.test(input.source_sha256) ||
      createHash("sha256").update(input.source_json).digest("hex") !==
        input.source_sha256 ||
      typeof input.source_receipt_sha256 !== "string" ||
      !SHA256.test(input.source_receipt_sha256) ||
      !fields(input.expected_identity, ["provider", "platform_account_id"]) ||
      !validId(input.expected_identity.provider) ||
      !validId(input.expected_identity.platform_account_id) ||
      !validId(input.external_conversation_id)
    )
      throw new RunnerError(400, "invalid_completion_recovery");
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          completion_recovery_session_id: sessionId,
          execution_id: input.execution_id,
          provider: input.expected_identity.provider,
          platform_account_id: input.expected_identity.platform_account_id,
          external_conversation_id: input.external_conversation_id,
          source_capture_id: input.source_capture_id,
          source_sha256: input.source_sha256,
          source_receipt_sha256: input.source_receipt_sha256,
        }),
      )
      .digest("hex");
    const previous = executions.get(input.execution_id);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new RunnerError(409, "execution_conflict");
      return previous.promise;
    }
    const record = session(sessionId);
    const reply = (status, stage, code, reason) => ({
      execution_id: input.execution_id,
      external_conversation_id: input.external_conversation_id,
      source_capture_id: input.source_capture_id,
      source_sha256: input.source_sha256,
      source_receipt_sha256: input.source_receipt_sha256,
      status,
      ...(stage
        ? { diagnostic: { stage, code, ...(reason ? { reason } : {}) } }
        : {}),
    });
    const adapter = providerCompletionRecoveryAdapter(record.platform);
    if (!adapter || record.platform !== input.expected_identity.provider)
      return reply("retained", "scope", "unsupported_platform");
    if (!record.completed)
      return reply("needs_login", "identity", "reauth_required");
    if (record.busy) throw new RunnerError(409, "session_busy");
    record.busy = true;
    const entry = { fingerprint, promise: null, settledAt: null };
    const deadlineAt = performance.now() + Math.min(60_000, executionTimeoutMs);
    const expired = () => performance.now() >= deadlineAt;
    const deadlineReply = () =>
      reply("unknown", "deadline", "deadline_exceeded");
    const page = {
      async evaluate(fn, args) {
        if (expired()) throw new Error("recovery_deadline");
        return record.page.evaluate(fn, args);
      },
      async evaluateHandle(fn, args) {
        if (expired()) throw new Error("recovery_deadline");
        return record.page.evaluateHandle(fn, args);
      },
      url: () => record.page.url(),
      mainFrame: () => record.page.mainFrame(),
      isClosed: () => record.page.isClosed(),
      on: (event, listener) => record.page.on(event, listener),
      off: (event, listener) => record.page.off(event, listener),
    };
    const identityFailure = (identity) => {
      if (!validateIdentity(identity))
        return reply("needs_login", "identity", "reauth_required");
      if (
        identity.platform_account_id !==
          input.expected_identity.platform_account_id ||
        identity.platform_account_id !== record.identity?.platform_account_id
      )
        return reply("retained", "identity", "account_mismatch");
      return null;
    };
    let timer;
    const work = (async () => {
      try {
        const identity = await record.adapter.identify(page);
        if (expired()) return deadlineReply();
        const failure = identityFailure(identity);
        if (failure) return failure;
        let historyReason;
        const result = await adapter.read(page, input, {
          onFailureReason: (reason) => {
            if (!expired()) historyReason ??= reason;
          },
          timeoutMs: Math.max(
            1,
            Math.min(12_000, Math.floor(deadlineAt - performance.now())),
          ),
        });
        if (expired()) return deadlineReply();
        if (!result && historyReason === "source_ineligible")
          return reply("retained", "source", "source_ineligible");
        if (!result)
          return reply(
            "retained",
            "history",
            "completion_unverified",
            historyReason,
          );
        // Recheck independently after the read: login drift cannot promote
        // history observed under another account into recovery evidence.
        const finalIdentity = await record.adapter.identify(page);
        if (expired()) return deadlineReply();
        const finalFailure = identityFailure(finalIdentity);
        if (finalFailure) return finalFailure;
        return {
          ...reply("recovered"),
          recovery_identity: {
            provider: record.platform,
            platform_account_id: identity.platform_account_id,
          },
          observed_at: result.observed_at,
          completion: result.completion,
          history_json: result.history_json,
          history_sha256: createHash("sha256")
            .update(result.history_json)
            .digest("hex"),
        };
      } catch {
        return expired()
          ? deadlineReply()
          : reply("unknown", "runner", "transport_unknown");
      } finally {
        clearTimeout(timer);
        record.busy = false;
        record.lastTouched = clock();
        entry.settledAt = clock();
      }
    })();
    entry.promise = Promise.race([
      work,
      new Promise((resolve) => {
        const expire = () => {
          const remaining = deadlineAt - performance.now();
          if (remaining > 0) {
            timer = setTimeout(expire, Math.max(1, Math.ceil(remaining)));
            return;
          }
          resolve(deadlineReply());
        };
        timer = setTimeout(
          expire,
          Math.max(1, Math.ceil(deadlineAt - performance.now())),
        );
      }),
    ]);
    executions.set(input.execution_id, entry);
    return entry.promise;
  }

  async function cleanupConversation(sessionId, input, authorizeDeletion) {
    if (
      !validId(sessionId) ||
      !fields(input, [
        "execution_id",
        "expected_identity",
        "external_conversation_id",
        "action",
        "authorization_ticket",
      ]) ||
      typeof input.execution_id !== "string" ||
      !UUID.test(input.execution_id) ||
      !fields(input.expected_identity, ["provider", "platform_account_id"]) ||
      !providerCleanupAdapter(input.expected_identity.provider) ||
      !validId(input.expected_identity.platform_account_id) ||
      !validId(input.external_conversation_id) ||
      !["delete", "reconcile"].includes(input.action) ||
      (input.authorization_ticket !== undefined &&
        (typeof input.authorization_ticket !== "string" ||
          !/^(?:[0-9a-f]{2}){1,2048}$/.test(input.authorization_ticket)))
    )
      throw new RunnerError(400, "invalid_cleanup");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ cleanup_session_id: sessionId, ...input }))
      .digest("hex");
    const previous = executions.get(input.execution_id);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new RunnerError(409, "execution_conflict");
      return previous.promise;
    }
    const record = session(sessionId);
    const reply = (status, candidate) => {
      const diagnostic = cleanupDiagnostic(candidate);
      return {
        execution_id: input.execution_id,
        external_conversation_id: input.external_conversation_id,
        status,
        ...(diagnostic ? { diagnostic } : {}),
      };
    };
    const cleanupAdapter = providerCleanupAdapter(record.platform);
    if (!cleanupAdapter || record.platform !== input.expected_identity.provider)
      return reply("retained", {
        stage: "scope",
        code: "unsupported_platform",
      });
    if (!record.completed)
      return reply("needs_login", {
        stage: "identity",
        code: "reauth_required",
      });
    if (record.busy) throw new RunnerError(409, "session_busy");
    if (
      input.action === "delete" &&
      (!input.authorization_ticket || typeof authorizeDeletion !== "function")
    )
      return reply("retained", {
        stage: "authorization",
        code: "authorization_required",
      });
    record.busy = true;
    const entry = { fingerprint, promise: null, settledAt: null };
    const deadlineAt = performance.now() + Math.min(60_000, executionTimeoutMs);
    const expired = () => performance.now() >= deadlineAt;
    const deadlineReply = () =>
      reply("unknown", {
        stage: "deadline",
        code: "deadline_exceeded",
      });
    // No operation may start after the lifecycle deadline. Already-dispatched
    // requests remain ambiguous and keep the session reserved until settled.
    const page = {
      async evaluate(fn, args) {
        if (expired()) throw new Error("cleanup_deadline");
        return record.page.evaluate(fn, args);
      },
      async evaluateHandle(fn, args) {
        if (expired()) throw new Error("cleanup_deadline");
        return record.page.evaluateHandle(fn, args);
      },
      url: () => record.page.url(),
      mainFrame: () => record.page.mainFrame(),
      isClosed: () => record.page.isClosed(),
      on: (event, listener) => record.page.on(event, listener),
      off: (event, listener) => record.page.off(event, listener),
    };
    let timer;
    const work = (async () => {
      try {
        const identity = await record.adapter.identify(record.page);
        if (expired()) return deadlineReply();
        if (!validateIdentity(identity))
          return reply("needs_login", {
            stage: "identity",
            code: "reauth_required",
          });
        if (
          identity.platform_account_id !==
            input.expected_identity.platform_account_id ||
          identity.platform_account_id !== record.identity.platform_account_id
        )
          return reply("retained", {
            stage: "identity",
            code: "account_mismatch",
          });
        const options = {
          expectedUserId: input.expected_identity.platform_account_id,
          chatId: input.external_conversation_id,
          timeoutMs: Math.max(
            1,
            Math.min(12_000, Math.floor(deadlineAt - performance.now())),
          ),
        };
        let authorizationDiagnostic;
        const result =
          input.action === "reconcile"
            ? await cleanupAdapter.recover(page, {
                ...options,
                verifyAbsence: true,
              })
            : await cleanupAdapter.delete(page, {
                ...options,
                async authorizeDeletion() {
                  if (expired()) throw new Error("cleanup_deadline");
                  const authority = await authorizeDeletion({
                    schema_version: 1,
                    authorization_ticket: input.authorization_ticket,
                    runner_session_id: sessionId,
                    platform_account_id: options.expectedUserId,
                    external_conversation_id: options.chatId,
                  });
                  if (expired()) throw new Error("cleanup_deadline");
                  if (
                    typeof authority?.delete_not_after !== "string" ||
                    !Number.isFinite(Date.parse(authority.delete_not_after)) ||
                    Date.parse(authority.delete_not_after) <= Date.now()
                  ) {
                    authorizationDiagnostic = {
                      stage: "authorization",
                      code: "authorization_expired",
                    };
                    throw new Error("cleanup_authorization_expired");
                  }
                  if (
                    typeof authority.retained_message_inventory_sha256 !==
                      "string" ||
                    !SHA256.test(authority.retained_message_inventory_sha256)
                  )
                    throw new Error("cleanup_inventory_required");
                  return authority;
                },
              });
        if (expired()) return deadlineReply();
        return reply(
          {
            deleted: "deleted",
            recovered: "present",
            absent: input.action === "reconcile" ? "absent" : "unknown",
            unknown: "unknown",
            retained: "retained",
            reauth_required: "needs_login",
          }[result.status] ?? "unknown",
          authorizationDiagnostic ?? result.diagnostic,
        );
      } catch {
        return expired()
          ? deadlineReply()
          : reply("unknown", {
              stage: "runner",
              code: "transport_unknown",
            });
      } finally {
        clearTimeout(timer);
        record.busy = false;
        record.lastTouched = clock();
        entry.settledAt = clock();
      }
    })();
    entry.promise = Promise.race([
      work,
      new Promise((resolve) => {
        const expire = () => {
          const remaining = deadlineAt - performance.now();
          if (remaining > 0) {
            // A timer wakeup does not prove the monotonic deadline has passed.
            timer = setTimeout(expire, Math.max(1, Math.ceil(remaining)));
            return;
          }
          resolve(deadlineReply());
        };
        timer = setTimeout(
          expire,
          Math.max(1, Math.ceil(deadlineAt - performance.now())),
        );
      }),
    ]);
    executions.set(input.execution_id, entry);
    return entry.promise;
  }

  async function close(id) {
    const record = sessions.get(id);
    if (!record) throw new RunnerError(404, "session_not_found");
    if (record.busy && !record.closing)
      throw new RunnerError(409, "session_busy");
    await closeRecord(id, record);
  }

  function requireGeneration(expected) {
    if (typeof expected !== "string" || !UUID.test(expected))
      throw new RunnerError(400, "invalid_generation");
    if (expected !== generation)
      throw new RunnerError(409, "runner_generation_mismatch");
  }

  async function disposeSession(id, input) {
    if (!validId(id) || !fields(input, ["expected_generation"]))
      throw new RunnerError(400, "invalid_disposal");
    requireGeneration(input.expected_generation);
    const record = sessions.get(id);
    if (record?.busy && !record.closing)
      throw new RunnerError(409, "session_busy");
    // Synchronous fence insertion precedes resource disposal and every await.
    // A failed close leaves its resource record for a real retry, not a receipt.
    disposedIds.add(id);
    if (record) await closeRecord(id, record);
    return { session_id: id, generation, state: "disposed" };
  }

  async function shutdown() {
    clearInterval(maintenance);
    shuttingDown = true;
    executions.clear();
    await Promise.allSettled(
      [...sessions].map(([id, record]) => closeRecord(id, record)),
    );
    if (browserPromise) await (await browserPromise).close();
  }

  return {
    executionProvenance: provenance,
    create,
    desktopEndpoint,
    attachDesktopClient,
    status,
    complete,
    measurementOptions,
    execute,
    executeRich,
    cleanupConversation,
    recoverConversationCompletion,
    close,
    lifecycle: () => ({ generation }),
    disposeSession,
    shutdown,
    reap,
    capabilities,
  };
}

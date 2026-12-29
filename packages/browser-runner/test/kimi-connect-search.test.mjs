import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { chromium } from "playwright";
import { measureKimi } from "../src/adapters.mjs";
import { createRunner } from "../src/runner.mjs";
import {
  matchesKimiChatRequest,
  configureKimiSearch,
  observeKimiConnectSearch as observeCapturedSearch,
  reduceKimiConnectExchange,
} from "../src/kimi-connect-search.mjs";

// This suite exercises transport/UI ownership with a deterministic fixture
// interpreter. Live response interpretation is tested in the AI suites.
const observeKimiConnectSearch = (page, payload, options) =>
  observeCapturedSearch(page, payload, {
    ...options,
    interpret: async (exchange, context) =>
      reduceKimiConnectExchange(exchange, context),
  });

const QUESTION = "What does this example mean?";
const MODEL = "example-model";
const frozen = {
  target_id: "11111111-1111-4111-8111-111111111111",
  account_id: "22222222-2222-4222-8222-222222222222",
  provider: "kimi",
  model: MODEL,
  surface: "consumer_web",
  search_mode: "web_search",
  protocol_version: "v1",
  question_set_version: "v1",
  question: QUESTION,
  market: "test-market",
  language: "en",
  scheduled_at: "2026-01-01T00:00:00Z",
  sample_ordinal: 0,
};

function configurationPage(
  failedStage,
  error,
  { failReadback = false, family = "plain-chat", selected = false } = {},
) {
  let reads = 0;
  const click = (stage) => async (options) => {
    assert.equal(options.timeout, 5_000);
    if (failedStage === stage) throw error;
  };
  return {
    goto: async () => {},
    url: () => "https://www.kimi.com/",
    locator: () => ({ waitFor: async () => {} }),
    keyboard: { press: async () => {} },
    getByTestId(name) {
      if (name === "model-select-trigger")
        return { click: click("config_model_menu") };
      if (name === "toolkit-trigger-btn")
        return { click: click("config_toolkit") };
      assert.equal(name, "model-option");
      return {
        first: () => ({
          waitFor: async (options) => {
            assert.equal(options.timeout, 5_000);
          },
        }),
        all: async () => [
          {
            getAttribute: async (name) =>
              name === "data-model-family"
                ? family
                : name === "aria-checked"
                  ? String(selected)
                  : MODEL,
            click: click("config_model_selection"),
          },
        ],
      };
    },
    getByRole(role) {
      if (role === "menuitem") return { click: click("config_search_menu") };
      assert.equal(role, "menuitemradio");
      return {
        getAttribute: async () => {
          reads += 1;
          if (
            failedStage === "config_search_setting" &&
            (!failReadback || reads === 2)
          )
            throw error;
          return "true";
        },
      };
    },
  };
}

test("configuration errors retain only fixed menu stage and error class", async () => {
  for (const stage of [
    "config_model_menu",
    "config_model_selection",
    "config_toolkit",
    "config_search_menu",
    "config_search_setting",
  ]) {
    for (const name of ["Error", "TimeoutError"]) {
      const error = new Error(
        "synthetic-private-detail https://example.org/private",
      );
      error.name = name;
      const diagnostics = [];
      await assert.rejects(
        configureKimiSearch(
          configurationPage(stage, error),
          MODEL,
          true,
          (entry) => diagnostics.push(entry),
        ),
        (thrown) => thrown === error,
      );
      assert.deepEqual(diagnostics, [
        {
          kind: "observation_diagnostic",
          schema_version: "geo.observation.diagnostic.v1",
          stage,
          code: name === "TimeoutError" ? "timeout" : "unexpected_exception",
        },
      ]);
    }
  }
});

test("agent models permit automatic search without opening a missing switch", async () => {
  for (const searchEnabled of [true, false]) {
    const page = configurationPage(
      "config_toolkit",
      new Error("UnexpectedToolkit"),
      {
        family: "agent",
      },
    );
    assert.equal(
      await configureKimiSearch(page, MODEL, searchEnabled),
      searchEnabled,
    );
  }
});

test("selected agent models do not click an already active option", async () => {
  const page = configurationPage(
    "config_model_selection",
    new Error("UnexpectedSelection"),
    {
      family: "agent",
      selected: true,
    },
  );
  assert.equal(await configureKimiSearch(page, MODEL), true);
});

test("unknown model families do not claim a configured search setting", async () => {
  const page = configurationPage(undefined, undefined, {
    family: "unrecognized",
  });
  assert.equal(await configureKimiSearch(page, MODEL), false);
});

test("configuration readback retains false return and emits safe timeout diagnostic", async () => {
  const diagnostics = [];
  const error = new DOMException("synthetic-private-detail", "TimeoutError");
  assert.equal(
    await configureKimiSearch(
      configurationPage("config_search_setting", error, { failReadback: true }),
      MODEL,
      false,
      (entry) => diagnostics.push(entry),
    ),
    false,
  );
  assert.equal(diagnostics[0].stage, "config_search_setting");
  assert.equal(diagnostics[0].code, "timeout");
  assert.equal(await configureKimiSearch(configurationPage(), MODEL), true);
});

test("unknown adapter preserves fine configuration diagnostics before submitting", async () => {
  const result = await measureKimi(
    configurationPage(
      "config_search_menu",
      new DOMException("synthetic-private-detail", "TimeoutError"),
    ),
    frozen,
    { expectedAccountId: "synthetic-private-account" },
  );
  assert.equal(result.status, "unknown");
  assert.equal(result.evidence[0].stage, "config_search_menu");
  assert.equal(result.evidence[0].code, "timeout");
  assert.equal(Object.hasOwn(result.evidence[0], "route"), false);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private/u);
});

test("unknown adapter evidence keeps safe stage diagnostics without successful observation", async () => {
  let navigations = 0;
  const outcome = await measureKimi(
    {
      goto: async () => {
        navigations += 1;
        throw new Error(
          "synthetic-private-credential https://example.org/private",
        );
      },
    },
    frozen,
    { expectedAccountId: "synthetic-private-account" },
  );
  assert.equal(navigations, 1);
  assert.equal(outcome.status, "unknown");
  assert.equal(outcome.reason, "official_search_observation_unverified");
  assert.equal(Object.hasOwn(outcome, "raw_answer"), false);
  assert.deepEqual(outcome.evidence, [
    {
      kind: "observation_diagnostic",
      schema_version: "geo.observation.diagnostic.v1",
      stage: "navigation",
      code: "unexpected_exception",
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(outcome),
    /synthetic-private|example\.org/u,
  );
});

test("task capture time consumed by configuration cannot fill the composer", async () => {
  const page = configurationPage();
  let fills = 0;
  page.locator = () => ({
    waitFor: async () => {},
    isVisible: async () => true,
    fill: async () => fills++,
  });
  const getByTestId = page.getByTestId;
  page.getByTestId = (name) => {
    const locator = getByTestId(name);
    if (name === "model-option") {
      const all = locator.all;
      locator.all = async () => {
        const options = await all();
        options[0].click = async () => {
          await new Promise((resolve) => setTimeout(resolve, 75));
        };
        return options;
      };
    }
    return locator;
  };
  const diagnostics = [];
  assert.equal(
    await observeKimiConnectSearch(page, frozen, {
      deadlineAt: performance.now() + 10_050,
      onDiagnostic: (entry) => diagnostics.push(entry),
    }),
    null,
  );
  assert.equal(fills, 0);
  assert.equal(diagnostics.at(-1).stage, "composer");
  assert.equal(diagnostics.at(-1).code, "budget_exhausted");
});

const request = {
  tools: [{ type: "SEARCH", search: {} }],
  message: { role: "user", blocks: [{ text: { content: QUESTION } }] },
  options: { model: MODEL },
  chat_id: "",
};
const messages = [
  { chat: { id: "chat-1" } },
  { message: { id: "assistant-1", role: "assistant", status: "GENERATING" } },
  {
    block: {
      id: "search-block-1",
      message_id: "assistant-1",
      search: { keywords: ["example"], web_pages: [] },
    },
    event_offset: "4",
  },
  {
    block: {
      id: "answer-block",
      message_id: "assistant-1",
      text: { content: "An " },
    },
    op: "set",
    mask: "block",
  },
  {
    ref: {
      id: "ref-1",
      message_id: "assistant-1",
      search: {
        id: "chunk-1",
        base: { url: "https://example.org/cited", title: "Cited" },
        ref_index: 1,
      },
    },
  },
  {
    message: {
      id: "assistant-1",
      role: "assistant",
      refs: {
        used_search_chunks: [
          {
            id: "chunk-1",
            base: { url: "https://example.org/cited" },
            ref_index: 1,
          },
        ],
      },
    },
  },
  {
    block: {
      id: "answer-block",
      message_id: "assistant-1",
      text: { content: "answer." },
    },
    op: "append",
  },
  { message: { id: "assistant-1", status: "COMPLETED" } },
  { done: {} },
];
const exchange = {
  messages,
  started_at: "2026-01-01T00:00:00.000Z",
  received_at: "2026-01-01T00:00:01.000Z",
};

test("active capture can finish beyond the source estimate within the task deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const page = Object.assign(new EventEmitter(), configurationPage());
  const origin = "http://127.0.0.1:12345";
  page.url = () => origin;
  page.locator = (selector) =>
    selector === ".send-button-container"
      ? {
          getAttribute: async () => "",
          click: async () => {
            setTimeout(
              () =>
                page.emit("response", {
                  url: () =>
                    origin + "/apiv2/kimi.gateway.chat.v1.ChatService/Chat",
                  status: () => 200,
                  headers: () => ({
                    "content-type": "application/connect+json",
                  }),
                  request: () => ({
                    method: () => "POST",
                    headers: () => ({
                      "content-type": "application/connect+json",
                    }),
                    postDataBuffer: () => frame(0, request),
                  }),
                  body: async () =>
                    Buffer.concat([
                      ...messages.map((value) => frame(0, value)),
                      frame(2, {}),
                    ]),
                }),
              130_000,
            );
          },
        }
      : {
          waitFor: async () => {},
          isVisible: async () => true,
          fill: async () => {},
        };
  const result = observeKimiConnectSearch(page, frozen, {
    trustedOrigin: origin,
    deadlineAt: 240_000,
    timeoutMs: 120_000,
  });
  await setImmediate();
  now = 130_000;
  t.mock.timers.tick(130_000);
  await setImmediate();
  assert.equal((await result)?.raw_answer, "An answer.");
});

test("reduces one searched completed assistant message and cited chunks only", () => {
  const found = reduceKimiConnectExchange(exchange, {
    question: QUESTION,
    model: MODEL,
    request,
  });
  assert.equal(found.raw_answer, "An answer.");
  assert.deepEqual(found.citations, ["https://example.org/cited"]);
  assert.deepEqual(found.search_event, {
    kind: "official_search_event",
    source: "provider_connect_stream",
    provenance: "live",
    chat_id: "chat-1",
    message_id: "assistant-1",
    block_id: "search-block-1",
    event_offset: "4",
    observed_at: exchange.received_at,
    request_model: MODEL,
    request_question_sha256:
      "431a62b35d7b8c614e18530c9778e12a2deb822eafa5d833eb843db41f103432",
  });
});

test("rejects missing search/completion, answer from other message, failed final status, and mismatched frozen request", () => {
  const cases = [
    messages.filter((item) => !item.block?.search),
    messages.map((item) =>
      item.block?.search
        ? { ...item, block: { ...item.block, search: {} } }
        : item,
    ),
    messages.filter((item) => item.message?.status !== "COMPLETED"),
    messages.map((item) =>
      item.block?.search
        ? { ...item, block: { ...item.block, message_id: "other-assistant" } }
        : item,
    ),
    [...messages, { message: { id: "assistant-1", status: "ERROR" } }],
    messages.filter((item) => !item.chat),
    messages.map((item) =>
      item.message?.role === "assistant"
        ? { ...item, message: { ...item.message, chat_id: "other-chat" } }
        : item,
    ),
  ];
  for (const list of cases) {
    assert.equal(
      reduceKimiConnectExchange(
        { ...exchange, messages: list },
        { question: QUESTION, model: MODEL, request },
      ),
      null,
    );
  }
  assert.equal(
    reduceKimiConnectExchange(exchange, {
      question: QUESTION + "changed",
      model: MODEL,
      request,
    }),
    null,
  );
});

function frame(flag, data) {
  const bytes = Buffer.from(JSON.stringify(data), "utf8");
  const header = Buffer.alloc(5);
  header[0] = flag;
  header.writeUInt32BE(bytes.length, 1);
  return Buffer.concat([header, bytes]);
}

test("framed UI request binds the frozen task independently of provider tool configuration", () => {
  const clientRequest = (body) => ({
    postDataBuffer: () => frame(0, body),
    headers: () => ({ "content-type": "application/connect+json" }),
  });
  assert.equal(
    matchesKimiChatRequest(clientRequest(request), QUESTION, MODEL),
    true,
    "protobuf JSON may omit false and empty scalar defaults",
  );
  const currentClient = {
    ...request,
    tools: [
      { type: "TOOL_TYPE_SEARCH", search: { force: false } },
      { type: "TOOL_TYPE_ASK_USER" },
    ],
  };
  assert.equal(
    matchesKimiChatRequest(clientRequest(currentClient), QUESTION, MODEL),
    true,
    "tool settings do not establish whether the response used search",
  );
  for (const tools of [
    undefined,
    [],
    [{ type: "TOOL_TYPE_SEARCH", search: {} }],
    [
      { type: "TOOL_TYPE_SEARCH", search: { force: true } },
      { type: "TOOL_TYPE_CRON_JOB" },
    ],
    [{ type: "TOOL_TYPE_SEARCH" }, { type: "TOOL_TYPE_CRON_JOB" }],
    [{ type: "TOOL_TYPE_CRON_JOB" }, { type: "TOOL_TYPE_SEARCH", search: {} }],
    [{ type: "TOOL_TYPE_SEARCH", search: {} }, { type: "OTHER_TOOL" }],
    [
      { type: "TOOL_TYPE_SEARCH", search: {} },
      { type: "TOOL_TYPE_CRON_JOB", search: {} },
    ],
    [
      { type: "TOOL_TYPE_SEARCH", search: {} },
      { type: "TOOL_TYPE_CRON_JOB" },
      { type: "OTHER_TOOL" },
    ],
  ]) {
    assert.equal(
      matchesKimiChatRequest(
        clientRequest({ ...currentClient, tools }),
        QUESTION,
        MODEL,
      ),
      true,
      "tool settings do not alter ownership of the exact frozen task",
    );
  }
  for (const wrong of [
    { ...request, chat_id: "existing-chat" },
    {
      ...request,
      options: { model: MODEL },
      message: { role: "assistant", blocks: request.message.blocks },
    },
    {
      ...request,
      message: {
        ...request.message,
        blocks: [{ text: { content: QUESTION + " changed" } }],
      },
    },
    { ...request, options: { model: "other" } },
    {
      ...request,
      message: {
        ...request.message,
        blocks: [...request.message.blocks, { text: { content: "extra" } }],
      },
    },
  ]) {
    assert.equal(
      matchesKimiChatRequest(clientRequest(wrong), QUESTION, MODEL),
      false,
    );
  }
  assert.equal(
    matchesKimiChatRequest(
      {
        ...clientRequest(request),
        postDataBuffer: () => Buffer.from(JSON.stringify(request), "utf8"),
      },
      QUESTION,
      MODEL,
    ),
    false,
  );
});

test("late chat identity cannot legitimize a message from another chat", () => {
  const reordered = structuredClone(messages);
  const chat = reordered.shift();
  reordered[0].message.chat_id = "different-chat";
  reordered.splice(1, 0, chat);
  assert.equal(
    reduceKimiConnectExchange(
      { ...exchange, messages: reordered },
      { question: QUESTION, model: MODEL, request },
    ),
    null,
  );
  reordered[0].message.chat_id = "chat-1";
  assert.equal(
    reduceKimiConnectExchange(
      { ...exchange, messages: reordered },
      { question: QUESTION, model: MODEL, request },
    )?.raw_answer,
    "An answer.",
  );
});

test("invalid cited URL cannot silently fall back to an earlier valid ref", () => {
  const changed = structuredClone(messages);
  const cited = changed.find((event) => event.message?.refs);
  cited.message.refs.used_search_chunks[0].base.url = "javascript:alert(1)";
  assert.equal(
    reduceKimiConnectExchange(
      { ...exchange, messages: changed },
      { question: QUESTION, model: MODEL, request },
    ),
    null,
  );
  const lateInvalid = structuredClone(messages);
  lateInvalid.push({
    ref: {
      message_id: "assistant-1",
      search: { id: "chunk-1", base: { url: "javascript:alert(1)" } },
    },
  });
  assert.equal(
    reduceKimiConnectExchange(
      { ...exchange, messages: lateInvalid },
      { question: QUESTION, model: MODEL, request },
    ),
    null,
  );
});

test("multiple search rounds are valid only when every block belongs to the same answer", () => {
  const several = structuredClone(messages);
  several.splice(3, 0, {
    block: {
      id: "search-block-2",
      message_id: "assistant-1",
      search: { keywords: ["second search"] },
    },
    event_offset: "5",
  });
  const reduce = () =>
    reduceKimiConnectExchange(
      { ...exchange, messages: several },
      { question: QUESTION, model: MODEL, request },
    );
  assert.equal(reduce()?.raw_answer, "An answer.");
  assert.equal(reduce()?.search_event.block_id, "search-block-1");
  several[3].block.message_id = "different-assistant";
  assert.equal(reduce(), null);
});

const pageHtml = `<!doctype html><html><body>
<button data-testid="model-select-trigger">Model</button>
<button data-testid="model-option" data-moon-key="example-model" data-model-family="plain-chat">Example</button>
<button data-testid="toolkit-trigger-btn">Tools</button>
<button role="menuitem">联网搜索</button>
<button role="menuitemradio" aria-checked="false">自动搜索</button>
<div role="textbox" contenteditable="true" class="chat-input-editor"></div>
<button class="send-button-container">Send</button>
<script>
  let enabled = document.querySelector('[role="menuitemradio"]').getAttribute("aria-checked") === "true";
  let selectedModel = "";
  document.querySelector('[data-testid="model-option"]').onclick = () => {
    selectedModel = "example-model";
  };
  document.querySelector('[role="menuitemradio"]').onclick = function () {
    enabled = true;
    this.setAttribute("aria-checked", "true");
  };
  document.querySelector(".send-button-container").onclick = async () => {
    const question = document.querySelector(".chat-input-editor").textContent;
    const body = {
      tools: enabled ? [{ type: "SEARCH", search: {} }] : [],
      message: { role: "user", blocks: [{ text: { content: question } }] },
      options: { model: selectedModel }
    };
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const frame = new Uint8Array(5 + bytes.length);
    new DataView(frame.buffer).setUint32(1, bytes.length);
    frame.set(bytes, 5);
    await fetch("/apiv2/kimi.gateway.chat.v1.ChatService/Chat", {
      method: "POST",
      headers: { "Content-Type": "application/connect+json" },
      body: frame
    });
  };
</script></body></html>`;

test("runner ownership diagnostics acknowledge only the persisted source binding", async (t) => {
  for (const mode of [
    "persisted",
    "failed",
    "invalid_ack",
    "wrong_provider",
    "wrong_conversation",
    "wrong_purpose",
    "unstaged",
  ]) {
    await t.test(mode, async () => {
      let sends = 0;
      let extractions = 0;
      const stored = [];
      const runner = createRunner({
        browserType: {
          async launch() {
            const browser = await chromium.launch({
              executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
            });
            return {
              close: () => browser.close(),
              async newContext(config) {
                const context = await browser.newContext(config);
                await context.route("**/*", async (route) => {
                  const request = route.request();
                  assert.equal(
                    new URL(request.url()).origin,
                    "https://www.kimi.com",
                  );
                  if (request.isNavigationRequest())
                    return route.fulfill({
                      contentType: "text/html; charset=utf-8",
                      body: pageHtml,
                    });
                  assert.ok(request.url().endsWith("/Chat"));
                  sends++;
                  return route.fulfill({
                    contentType: "application/connect+json",
                    body: Buffer.concat([
                      ...messages.map((message) => frame(0, message)),
                      frame(2, {}),
                    ]),
                  });
                });
                return context;
              },
            };
          },
        },
        platformAdapters: {
          kimi: {
            connectorVersion: "fixture.ownership.v1",
            entry: "https://www.kimi.com",
            operations: ["measure"],
            async identify() {
              return {
                platform_account_id: "synthetic-account",
                display_name: "Fixture",
              };
            },
            execute(page, _operation, payload, hooks) {
              return measureKimi(page, payload, {
                ...hooks,
                onConversationCaptured(receipt) {
                  if (mode === "unstaged") return { durable: false };
                  return hooks.onConversationCaptured(
                    mode === "wrong_provider"
                      ? { ...receipt, provider: "deepseek" }
                      : mode === "wrong_conversation"
                        ? { ...receipt, external_conversation_id: "other-chat" }
                        : mode === "wrong_purpose"
                          ? { ...receipt, purpose: "extraction" }
                          : receipt,
                  );
                },
              });
            },
          },
        },
      });
      try {
        await runner.create({
          session_id: "fixture-session",
          platform: "kimi",
          storage_state: { cookies: [], origins: [] },
        });
        await runner.complete("fixture-session");
        const input = {
          execution_id: "fixture-execution",
          session_id: "fixture-session",
          operation: "measure",
          payload: frozen,
          source_capture_ticket: "aabb",
        };
        const persist = async (body) => {
          stored.push(body);
          if (mode === "failed")
            throw new Error("synthetic persistence failure");
          return mode === "invalid_ack"
            ? {}
            : {
                schema_version: 1,
                capture_id: "33333333-3333-4333-8333-333333333333",
                digest_sha256: body.snapshot.source_sha256,
                stored_at: "2026-01-01T00:00:00Z",
              };
        };
        const result = await runner.execute(input, persist, {
          async policy() {
            return { prefer_connected_account: false, config_version: 1 };
          },
          async extract() {
            extractions++;
            return {
              status: "accepted",
              intent_id: "99999999-9999-4999-8999-999999999999",
            };
          },
        });
        assert.equal(result.status, "unknown");
        const ownership = result.evidence.find(
          (entry) => entry.kind === "provider_conversation_ownership",
        );
        assert.ok(ownership, JSON.stringify(result));
        assert.equal(
          ownership?.ownership_receipt_status,
          mode === "persisted" ? "persisted" : "unpersisted",
        );
        assert.equal(stored.length, 1);
        const capture = result.evidence.find(
          (entry) => entry.kind === "observation_capture",
        );
        assert.equal(capture.source_json, stored[0].snapshot.source_json);
        assert.equal(capture.source_sha256, stored[0].snapshot.source_sha256);
        assert.equal(
          stored[0].owned_conversation !== undefined,
          !["wrong_provider", "wrong_purpose", "unstaged"].includes(mode),
        );
        assert.equal(
          extractions,
          ["failed", "invalid_ack"].includes(mode) ? 0 : 1,
        );
        if (extractions) assert.equal(result.reason, "extraction_pending");
        await runner.execute(input, persist);
        assert.equal(sends, 1, "same execution must never send again");
      } finally {
        await runner.shutdown();
      }
    });
  }
});

test("loading-shell readiness is bounded and never fills or sends after timeout or cancellation", async (t) => {
  let sends = 0;
  let readinessDelayMs;
  const server = createServer((incoming, reply) => {
    if (incoming.method === "GET" && incoming.url === "/") {
      const html = pageHtml.replace("<body>", "<body><main hidden>").replace(
        "</body>",
        `</main><script>
            window.configurationClicks = 0;
            window.composerInputs = 0;
            document.querySelector('[data-testid="model-select-trigger"]')
              .addEventListener("click", () => window.configurationClicks++);
            document.querySelector(".chat-input-editor")
              .addEventListener("input", () => window.composerInputs++);
            window.revealFixture = () => document.querySelector("main").hidden = false;
            ${readinessDelayMs === undefined ? "" : `setTimeout(window.revealFixture, ${readinessDelayMs});`}
          </script></body>`,
      );
      reply.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      reply.end(html);
      return;
    }
    if (incoming.method === "POST" && incoming.url.endsWith("/Chat")) {
      sends += 1;
      reply.writeHead(200, { "content-type": "application/connect+json" });
      for (const event of messages) reply.write(frame(0, event));
      reply.end(frame(2, {}));
      return;
    }
    reply.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
    });
    const page = await browser.newPage();
    const trustedOrigin = `http://127.0.0.1:${server.address().port}`;
    const assertUntouched = async () => {
      assert.deepEqual(
        await page.evaluate(() => ({
          configurationClicks: window.configurationClicks,
          composerInputs: window.composerInputs,
          question: document.querySelector(".chat-input-editor").textContent,
        })),
        { configurationClicks: 0, composerInputs: 0, question: "" },
      );
      assert.equal(sends, 0);
    };
    await t.test(
      "task capture deadline expires while the shell stays unready",
      async () => {
        const diagnostics = [];
        assert.equal(
          await observeKimiConnectSearch(page, frozen, {
            trustedOrigin,
            deadlineAt: performance.now() + 10_250,
            onDiagnostic: (entry) => diagnostics.push(entry),
          }),
          null,
        );
        assert.equal(diagnostics.at(-1).stage, "composer");
        assert.equal(diagnostics.at(-1).code, "budget_exhausted");
        await assertUntouched();
      },
    );
    await t.test(
      "standalone timeout also bounds a permanently unready shell",
      async () => {
        const diagnostics = [];
        assert.equal(
          await observeKimiConnectSearch(page, frozen, {
            trustedOrigin,
            timeoutMs: 100,
            onDiagnostic: (entry) => diagnostics.push(entry),
          }),
          null,
        );
        assert.equal(diagnostics.at(-1).stage, "composer");
        assert.equal(diagnostics.at(-1).code, "timeout");
        await assertUntouched();
      },
    );
    await t.test(
      "cancellation returns promptly and late readiness cannot continue",
      async () => {
        await page.goto("about:blank");
        const controller = new AbortController();
        const diagnostics = [];
        const listeners = getEventListeners(controller.signal, "abort").length;
        const observing = observeKimiConnectSearch(page, frozen, {
          trustedOrigin,
          deadlineAt: performance.now() + 20_000,
          signal: controller.signal,
          onDiagnostic: (entry) => diagnostics.push(entry),
        });
        await page.waitForFunction(
          () => typeof window.revealFixture === "function",
        );
        assert.equal(
          getEventListeners(controller.signal, "abort").length,
          listeners + 1,
        );
        const cancelledAt = performance.now();
        controller.abort();
        assert.equal(await observing, null);
        assert.ok(performance.now() - cancelledAt < 1_000);
        assert.equal(diagnostics.at(-1).stage, "composer");
        assert.equal(diagnostics.at(-1).code, "cancelled");
        assert.equal(
          getEventListeners(controller.signal, "abort").length,
          listeners,
        );
        await page.evaluate(() => window.revealFixture());
        await page.locator(".chat-input-editor").waitFor({ state: "visible" });
        await assertUntouched();
      },
    );
    await t.test(
      "readiness beyond the model-menu timeout still selects the exact model and sends once",
      async () => {
        readinessDelayMs = 5_200;
        const observed = await observeKimiConnectSearch(page, frozen, {
          trustedOrigin,
        });
        assert.equal(observed?.raw_answer, "An answer.");
        assert.equal(sends, 1);
        assert.equal(await page.evaluate(() => window.configurationClicks), 1);
        assert.equal(await page.evaluate(() => window.composerInputs), 1);
        assert.equal(observed.search_event.request_model, MODEL);
      },
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("agent model UI preserves the requested selection without plain-chat search controls", async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><html><body>
      <button data-testid="model-select-trigger">Model</button>
      <button data-testid="model-option" data-moon-key="other-model" data-model-family="plain-chat" aria-checked="true">Other</button>
      <button data-testid="model-option" data-moon-key="example-model" data-model-family="agent" aria-checked="false">Example</button>
      <button data-testid="toolkit-trigger-btn">Tools</button>
      <script>
        window.actions = [];
        document.querySelector('[data-testid="toolkit-trigger-btn"]').onclick = () => window.actions.push("toolkit");
        document.querySelectorAll('[data-testid="model-option"]').forEach(option => {
          option.onclick = () => {
            window.actions.push(option.dataset.moonKey);
            document.querySelectorAll('[data-testid="model-option"]').forEach(other => {
              other.setAttribute("aria-checked", String(other === option));
            });
          };
        });
      </script></body></html>`);
    assert.equal(await configureKimiSearch(page, MODEL), true);
    assert.equal(await configureKimiSearch(page, MODEL), true);
    assert.equal(await configureKimiSearch(page, MODEL, false), false);
    assert.deepEqual(await page.evaluate(() => window.actions), [MODEL]);
    assert.equal(
      await page
        .locator('[data-testid="model-option"][aria-checked="true"]')
        .getAttribute("data-moon-key"),
      MODEL,
    );
  } finally {
    await browser.close();
  }
});

test("search configuration selects exact bilingual title prefixes with descriptions, never other tools", async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    for (const labels of [
      ["联网搜索", "自动搜索", "关闭搜索"],
      ["联网搜索\n搜索实时信息", "自动搜索\n按需联网", "关闭搜索\n不联网"],
      [
        "Web Search\nFind live news and info",
        "Auto search\nBrowses the web when needed",
        "Turn off search\nNo web access",
      ],
    ]) {
      await page.setContent(`<!doctype html><html><body>
        <button data-testid="model-select-trigger">Model</button>
        <button data-testid="model-option" data-moon-key="example-model" data-model-family="plain-chat">Example</button>
        <button data-testid="toolkit-trigger-btn">Tools</button>
        <button role="menuitem" data-wrong>Search</button>
        <button role="menuitem" data-wrong>Swarm Search</button>
        <button role="menuitem" data-wrong>Web Searchlight</button>
        <button role="menuitem" id="search">${labels[0]}</button>
        <button role="menuitemradio" data-wrong aria-checked="false">Auto searchlight</button>
        <button role="menuitemradio" data-wrong aria-checked="false">Turn off searchable tools</button>
        <button role="menuitemradio" id="auto" aria-checked="false">${labels[1]}</button>
        <button role="menuitemradio" id="off" aria-checked="true">${labels[2]}</button>
        <script>
          window.actions = [];
          document.querySelectorAll("[data-wrong]").forEach(button => {
            button.onclick = () => window.actions.push("wrong");
          });
          document.querySelector("#search").onclick = () => window.actions.push("search");
          for (const id of ["auto", "off"]) {
            document.getElementById(id).onclick = () => {
              window.actions.push(id);
              for (const other of ["auto", "off"])
                document.getElementById(other).setAttribute("aria-checked", String(other === id));
            };
          }
        </script></body></html>`);
      assert.equal(await configureKimiSearch(page, MODEL, true), true);
      assert.equal(await configureKimiSearch(page, MODEL, false), true);
      assert.deepEqual(await page.evaluate(() => window.actions), [
        "search",
        "auto",
        "search",
        "search",
        "off",
        "search",
      ]);
    }
  } finally {
    await browser.close();
  }
});

test("agent UI requests capture the exact task with optional provider tools", async () => {
  let tools;
  let sends = 0;
  const server = createServer((incoming, reply) => {
    if (incoming.url === "/") {
      reply.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      reply.end(
        pageHtml
          .replace(
            'data-model-family="plain-chat"',
            'data-model-family="agent"',
          )
          .replace(
            'enabled ? [{ type: "SEARCH", search: {} }] : []',
            JSON.stringify(tools) ?? "undefined",
          ),
      );
    } else if (
      incoming.method === "POST" &&
      incoming.url === "/apiv2/kimi.gateway.chat.v1.ChatService/Chat"
    ) {
      sends += 1;
      reply.writeHead(200, { "content-type": "application/connect+json" });
      for (const message of messages) reply.write(frame(0, message));
      reply.end(frame(2, {}));
    } else reply.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
    });
    for (tools of [
      undefined,
      [
        { type: "TOOL_TYPE_SEARCH", search: { force: false } },
        { type: "TOOL_TYPE_ASK_USER" },
      ],
    ]) {
      const page = await browser.newPage();
      const before = sends;
      const diagnostics = [];
      const result = await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: `http://127.0.0.1:${server.address().port}`,
        timeoutMs: 5_000,
        onDiagnostic: ({ stage, code }) => diagnostics.push(`${stage}:${code}`),
      });
      await page.close();
      const context = JSON.stringify({
        toolCount: tools?.length ?? 0,
        sends: sends - before,
        diagnostics,
      });
      assert.equal(sends - before, 1, context);
      assert.equal(result?.raw_answer, "An answer.", context);
    }
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("browser UI submits exactly once and its captured framed request creates v2 receipt", async () => {
  let sends = 0;
  let cookieSeen = false;
  let alreadyEnabled = false;
  let responseDelayMs = 0;
  let omitEnd = false;
  let navigationDelayMs = 0;
  let abortOnRequest;
  const server = createServer((incoming, reply) => {
    if (incoming.url === "/" && incoming.method === "GET") {
      reply.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "session=fixture-only; HttpOnly; SameSite=Lax",
      });
      const html = alreadyEnabled
        ? pageHtml.replace('aria-checked="false"', 'aria-checked="true"')
        : pageHtml;
      if (navigationDelayMs)
        setTimeout(() => reply.end(html), navigationDelayMs);
      else reply.end(html);
      return;
    }
    if (
      incoming.url === "/apiv2/kimi.gateway.chat.v1.ChatService/Chat" &&
      incoming.method === "POST"
    ) {
      sends += 1;
      cookieSeen = incoming.headers.cookie === "session=fixture-only";
      if (abortOnRequest) setTimeout(() => abortOnRequest.abort(), 0);
      reply.writeHead(200, { "content-type": "application/connect+json" });
      const finish = () => {
        for (const event of messages) reply.write(frame(0, event));
        reply.end(omitEnd ? undefined : frame(2, {}));
      };
      if (responseDelayMs) setTimeout(finish, responseDelayMs);
      else finish();
      return;
    }
    reply.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.GEO_TEST_CHROMIUM_PATH,
    });
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    let requestMatches = false;
    const ownershipReceipts = [];
    page.on("request", (item) => {
      if (item.url().endsWith("/Chat"))
        requestMatches = matchesKimiChatRequest(item, QUESTION, MODEL);
    });
    const observed = await observeKimiConnectSearch(page, frozen, {
      trustedOrigin: origin,
      timeoutMs: 5_000,
      onConversationCaptured: async (receipt) => {
        ownershipReceipts.push(receipt);
        return { durable: true };
      },
    });
    assert.equal(sends, 1);
    assert.equal(requestMatches, true);
    assert.equal(observed?.raw_answer, "An answer.");
    assert.equal(cookieSeen, true);
    assert.equal(observed?.ownership_receipt_status, "persisted");
    assert.deepEqual(ownershipReceipts, [
      {
        provider: "kimi",
        purpose: "measurement",
        external_conversation_id: "chat-1",
      },
    ]);
    assert.equal(JSON.stringify(observed).includes("fixture-only"), false);
    alreadyEnabled = true;
    const alreadyOn = await observeKimiConnectSearch(page, frozen, {
      trustedOrigin: origin,
      timeoutMs: 5_000,
    });
    assert.equal(alreadyOn?.raw_answer, "An answer.");
    assert.equal(sends, 2, "each independent observation submits once");
    responseDelayMs = 75;
    const afterDefaultCapture = await observeKimiConnectSearch(page, frozen, {
      trustedOrigin: origin,
      timeoutMs: 10,
      deadlineAt: performance.now() + 16_000,
    });
    assert.equal(afterDefaultCapture?.raw_answer, "An answer.");
    assert.equal(sends, 3, "the runner's remaining budget bounds capture");
    navigationDelayMs = 150;
    assert.equal(
      await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: origin,
        deadlineAt: performance.now() + 30,
      }),
      null,
      "a budget consumed during UI setup cannot submit",
    );
    navigationDelayMs = 0;
    assert.equal(sends, 3);
    assert.equal(
      await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: origin,
        deadlineAt: performance.now() - 1,
      }),
      null,
      "an expired runner budget cannot submit another question",
    );
    assert.equal(sends, 3);
    const cancelledBeforeSetup = new AbortController();
    cancelledBeforeSetup.abort();
    assert.equal(
      await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: origin,
        signal: cancelledBeforeSetup.signal,
      }),
      null,
    );
    assert.equal(sends, 3, "an aborted runner cannot submit");
    responseDelayMs = 0;
    omitEnd = true;
    const captureDiagnostics = [];
    const partialEvidence = [];
    const partialOwnership = [];
    assert.equal(
      await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: origin,
        deadlineAt: performance.now() + 11_000,
        onDiagnostic: (entry) => captureDiagnostics.push(entry),
        onEvidence: async (record) => partialEvidence.push(record),
        onConversationCaptured: async (receipt) => {
          partialOwnership.push(receipt);
          return { durable: false };
        },
      }),
      null,
      "an incomplete stream cannot become a successful observation",
    );
    assert.equal(partialEvidence.length, 1);
    assert.equal(partialEvidence[0].kind, "observation_capture");
    const partialSource = JSON.parse(partialEvidence[0].source_json);
    assert.equal(partialSource.capture_status.transport, "partial");
    assert.ok(partialSource.messages.length > 0);
    assert.equal(partialOwnership.length, 1);
    assert.equal(partialOwnership[0].external_conversation_id, "chat-1");
    assert.equal(partialEvidence[0].completion, undefined);
    assert.equal(captureDiagnostics.at(-1).stage, "capture");
    assert.ok(
      ["capture_unverified", "budget_exhausted"].includes(
        captureDiagnostics.at(-1).code,
      ),
    );
    assert.equal(sends, 4);
    omitEnd = false;
    responseDelayMs = 150;
    abortOnRequest = new AbortController();
    const responseListeners = page.listenerCount("response");
    assert.equal(
      await observeKimiConnectSearch(page, frozen, {
        trustedOrigin: origin,
        deadlineAt: performance.now() + 16_000,
        signal: abortOnRequest.signal,
      }),
      null,
      "a cancelled capture cannot accept a later valid response",
    );
    assert.equal(abortOnRequest.signal.aborted, true);
    assert.equal(sends, 5);
    assert.equal(page.listenerCount("response"), responseListeners);
    abortOnRequest = undefined;
    responseDelayMs = 0;
    const aiObserved = await observeCapturedSearch(page, frozen, {
      trustedOrigin: origin,
      timeoutMs: 5_000,
      interpret: async (captured, context) => {
        assert.equal(context.provider, "kimi");
        const found = reduceKimiConnectExchange(captured, context);
        return {
          raw_answer: found.raw_answer,
          citations: found.citations,
          chat_id: found.search_event.chat_id,
          message_id: found.search_event.message_id,
          block_id: found.search_event.block_id,
          audit: {
            kind: "observation_extraction",
            method: "llm_grounded",
            model: "extraction-model",
            prompt_version: "geo.observation.extract.v2",
            source_sha256: "b".repeat(64),
          },
        };
      },
    });
    assert.equal(aiObserved.raw_answer, "An answer.");
    assert.equal(aiObserved.search_event.source, "browser_response_ai");
    assert.equal(aiObserved.search_event.search_used, "yes");
    for (const field of ["chat_id", "message_id", "block_id"])
      assert.equal(Object.hasOwn(aiObserved.search_event, field), false);
    assert.equal(aiObserved.search_event.request_model, MODEL);
    assert.equal(aiObserved.search_event.extraction_model, "extraction-model");
    assert.equal(aiObserved.search_event.source_sha256, "b".repeat(64));
    assert.equal("event_offset" in aiObserved.search_event, false);
    assert.equal(sends, 6);
    const originalLocator = page.locator.bind(page);
    page.locator = (selector, ...args) =>
      selector.startsWith(".chat-content-item-assistant .markdown-container")
        ? {
            count: async () => {
              throw new Error("private rendered page failure");
            },
          }
        : originalLocator(selector, ...args);
    const withoutRenderedText = await observeKimiConnectSearch(page, frozen, {
      trustedOrigin: origin,
      timeoutMs: 5_000,
      interpret: (captured, context) => {
        assert.equal(context.renderedText, undefined);
        return reduceKimiConnectExchange(captured, context);
      },
    });
    assert.equal(withoutRenderedText?.raw_answer, "An answer.");
    assert.equal(sends, 7);
    // Runner stays fixture-stamped; a synthetic trace cannot verify a real account.
    assert.equal(
      (await measureKimi(null, frozen, { expectedAccountId: "fixture" }))
        .status,
      "unsupported",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

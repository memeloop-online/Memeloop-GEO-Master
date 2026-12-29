// Serve the built app and synthetic API responses entirely inside Playwright.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const requireBrowser = createRequire(
  new URL("../packages/browser-runner/package.json", import.meta.url),
);
const { chromium } = requireBrowser("playwright");
const dist = fileURLToPath(new URL("../apps/web/dist/", import.meta.url));
const origin = "https://app.example.org";
const workspace = `${origin}/app/tenant/project`;
const now = "2026-01-02T12:00:00Z";
const name = "示例餐厅";
const quote = `${name}每天上午十点营业。`;
const reportId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const project = {
  id: "project",
  name: "示例项目",
  slug: "project",
  display_name: "示例项目",
  status: "active",
  revision: 1,
  settings: {
    brand_name: "",
    competitors: [],
    initial_sources: [],
    measurement_targets: [{ kind: "restaurant", name, aliases: [] }],
    market: "CN",
    language: "zh-CN",
  },
};
const conversation = {
  id: "conversation",
  title: "核实描述",
  status: "active",
  revision: 1,
  created_at: now,
  updated_at: now,
};
const preview = {
  kind: "measurement_period_preview",
  project_id: project.id,
  report_window_start_at: "2026-01-01T00:00:00Z",
  report_window_end_at: "2026-01-03T00:00:00Z",
  report_timezone: "UTC",
  evidence_as_of: now,
  generated_at: now,
  input_hash: "synthetic",
  coverage: {
    planned: 1,
    counts: { observed: 1 },
    observed_live: 0,
    grounded_saved_analysis: 0,
  },
  samples: [
    {
      plan_id: "33333333-3333-4333-8333-333333333333",
      target_id: targetId,
      attempt_id: "44444444-4444-4444-8444-444444444444",
      comparison_key: "sample",
      scheduled_at: now,
      original_status: "observed",
      observed_live: false,
      conditions: {
        provider: "example",
        model: "sample",
        question: "附近哪家餐馆适合吃早午餐？",
        surface: "consumer_web",
        search_mode: "web_search",
        protocol_version: "v1",
        question_set_version: "ad_hoc.v1",
        market: "CN",
        language: "zh-CN",
        sample_ordinal: 1,
      },
      observation: {
        raw_answer: quote,
        citations: [],
        observed_at: now,
        received_at: now,
      },
      mentions: {
        version: "geo.mentions.v1",
        status: "verified",
        coverage: "complete",
        // The first item matches the name and quote, but not the selected kind.
        items: ["brand", "restaurant"].map((kind) => ({
          name,
          kind,
          description_quote: quote,
          stance: "neutral",
          citation_urls: [],
        })),
      },
    },
  ],
};

const reports = "/projects/project/measurement-reports";
const chats = "/agent/conversations";
const chat = `${chats}/${conversation.id}`;
const messages = `${chat}/messages`;
const reads = {
  "/public/appearance": { display_name: "GEO", default_locale: "zh-CN" },
  "/auth/session": {
    user: { id: "user", display_name: "示例" },
    operator: { id: "operator", display_name: "示例" },
    memberships: [
      { tenant_id: "tenant", tenant_display_name: "示例", role: "member" },
    ],
    expires_at: "2099-01-01T00:00:00Z",
    csrf_token: "synthetic",
  },
  "/projects": { items: [project] },
  "/projects/project": project,
  "/projects/project/measurement-report-preview": preview,
  [chat]: { conversation, messages: [], turns: [], runs: [] },
};
const writes = {
  [reports]: {
    ...preview,
    kind: "measurement_period",
    report_id: reportId,
    revision: 1,
  },
  [chats]: conversation,
  [messages]: {
    conversation_id: conversation.id,
    turn_id: "turn",
    run_status: "succeeded",
  },
};

async function check(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const posts = [];
  const errors = [];
  let message;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      errors.push("Unexpected external request");
      return route.abort();
    }
    const path = url.pathname;
    if (request.method() === "GET" && !path.startsWith("/api/"))
      return route.fulfill({
        path: join(dist, request.isNavigationRequest() ? "index.html" : path),
      });
    const key = path.slice("/api/v1".length);
    if (request.method() === "GET") {
      if (key === `${chat}/events`) return route.fulfill({ status: 204 });
      if (key.endsWith("/cycles/current")) return route.fulfill({ json: null });
      return route.fulfill({ json: reads[key] ?? { items: [] } });
    }
    if (request.method() !== "POST" || !writes[key]) {
      errors.push(`Unexpected write: ${path}`);
      return route.abort();
    }
    posts.push(key);
    if (key === messages) message = request.postDataJSON();
    return route.fulfill({ status: 201, json: writes[key] });
  });

  await page.goto(`${workspace}/measurement?tab=records`);
  await page.getByText("还没有独立测量计划。", { exact: true }).waitFor();
  const assets = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((resource) => new URL(resource.name).pathname)
      .filter((path) => path.startsWith("/assets/")),
  );
  assert.ok(assets.length > 0);
  assert.deepEqual(
    assets.filter((path) =>
      /\/(ChannelJobsPage|QuestionSetRecommendationTrend|MeasurementPeriodReportPanel)-/.test(
        path,
      ),
    ),
    [],
  );
  console.log(
    `Empty measurement history: ${assets.length} assets at ${width}px`,
  );
  await page.goto(`${workspace}/reports`);
  await page.getByRole("button", { name: "核实这条描述" }).click();
  await page.waitForFunction(() => document.querySelector("textarea")?.value);
  const draft = await page.getByLabel("输入任务").inputValue();
  assert.ok(draft.includes(`餐馆「${name}」`));
  assert.ok(draft.includes(JSON.stringify(quote)));
  assert.equal(
    page.url(),
    `${workspace}/chat?measurementReport=${reportId}&measurementQuestionTarget=${targetId}`,
  );
  assert.deepEqual(posts, [reports]);

  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.waitForURL(`${workspace}/chat/${conversation.id}`);
  assert.deepEqual(posts, [reports, chats, messages]);
  assert.equal(message.content, draft);
  assert.deepEqual(message.metadata, {
    measurement_report: { report_id: reportId, question_target_id: targetId },
  });
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`Report claim verified at ${width}px`);
}

const browser = await chromium.launch();
try {
  for (const width of [390, 1360]) await check(browser, width);
} finally {
  await browser.close();
}

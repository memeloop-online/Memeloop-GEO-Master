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
const corrections = "/projects/project/measurement-corrections";
const assess = `${corrections}/assess`;
const correctionId = "a1".repeat(32);
const retestId = "11111111-1111-4111-8111-111111111112";
const retestTargetId = "22222222-2222-4222-8222-222222222223";
const updated = `${name}每天上午九点开始营业。`;
const recorded = "2026-01-03T09:00:00Z";
const later = "2026-01-04T12:00:00Z";
const retest = structuredClone(preview);
Object.assign(retest, {
  kind: "measurement_period",
  report_id: retestId,
  revision: 1,
  report_window_start_at: preview.report_window_end_at,
  report_window_end_at: "2026-01-06T00:00:00Z",
  generated_at: "2026-01-06T00:00:00Z",
  evidence_as_of: "2026-01-06T00:00:00Z",
});
const sample = retest.samples[0];
sample.target_id = retestTargetId;
sample.scheduled_at = later;
sample.observation = {
  raw_answer: updated,
  observed_at: later,
  received_at: later,
  citations: [],
};
sample.mentions.items = [
  { ...sample.mentions.items[1], description_quote: updated },
];
const fact = "每天上午九点开门。\r\n周末照常。";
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
  const assets = [];
  const saved = [];
  const assessments = [];
  const fixtures = structuredClone(reads);
  let sourceReads = 0;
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
    if (path.startsWith("/assets/")) assets.push(path);
    if (request.method() === "GET" && !path.startsWith("/api/"))
      return route.fulfill({
        path: join(dist, request.isNavigationRequest() ? "index.html" : path),
      });
    const key = path.slice("/api/v1".length);
    if (request.method() === "GET") {
      if (key === reports)
        return route.fulfill({ json: { items: [retest, writes[reports]] } });
      if (key === `/measurement-reports/${retestId}`)
        return route.fulfill({ json: retest });
      if (key === assess) {
        assert.equal(url.searchParams.get("report_id"), reportId);
        assert.equal(url.searchParams.get("retest_report_id"), retestId);
        return route.fulfill({ json: assessments });
      }
      if (key === `/measurement-reports/${reportId}`)
        return route.fulfill({ json: writes[reports] });
      if (key === corrections) {
        assert.equal(url.searchParams.get("report_id"), reportId);
        return route.fulfill({ json: saved });
      }
      if (key === "/knowledge/sources") {
        sourceReads++;
        return route.fulfill({
          json: {
            items: ["internal", "public"].map((purpose) => ({
              purpose,
              source_id: purpose,
              name: purpose,
              kind: "text",
              state: "active",
              current_version_id: "v2",
              revision: 2,
            })),
          },
        });
      }
      if (key === "/knowledge/sources/public/versions/v2/content")
        return route.fulfill({
          json: {
            source_version_id: "v2",
            text: "营业时间\r\n" + fact + "详情见店内。",
          },
        });
      if (key === `${chat}/events`) return route.fulfill({ status: 204 });
      if (key.endsWith("/cycles/current")) return route.fulfill({ json: null });
      return route.fulfill({ json: fixtures[key] ?? { items: [] } });
    }
    if (key === corrections && request.method() === "POST") {
      posts.push(key);
      const body = request.postDataJSON();
      saved.push({
        ...body,
        created_at: recorded,
        id: correctionId,
        name,
        kind: "restaurant",
        description_quote: quote,
        source_name: "public",
      });
      return route.fulfill({ json: saved[0] });
    }
    if (key === assess && request.method() === "POST") {
      posts.push(key);
      const pair = {
        correction_id: saved[0].id,
        retest_report_id: retestId,
        retest_target_id: retestTargetId,
      };
      assert.deepEqual(request.postDataJSON(), {
        report_id: reportId,
        ...pair,
      });
      assessments.push({
        ...pair,
        assessed_at: retest.generated_at,
        verdict: "corrected",
        reason: "开门时间与营业说明一致。",
        evidence_quote: updated,
      });
      return route.fulfill({ json: assessments[0] });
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
  async function openReport(id) {
    await page.goto(`${workspace}/reports`);
    const details = page.locator(".measurement-report-details");
    await details.locator("summary").first().click();
    await details.locator(`select:has(option[value="${id}"])`).selectOption(id);
  }
  async function openClaim() {
    await openReport(reportId);
    await page.getByRole("button", { name: "描述纠错" }).click();
  }
  const before = sourceReads;
  await openClaim();
  const text = page.getByLabel("选中能说明实际情况的原文");
  await text.waitFor();
  assert.equal(sourceReads, before + 1);
  assert.equal(await page.getByLabel("依据资料").locator("option").count(), 1);
  await text.focus();
  await text.evaluate((el) =>
    el.setSelectionRange(el.value.indexOf("每天"), el.value.indexOf("详情")),
  );
  await page.getByRole("button", { name: "引用选段或全文" }).click();
  assert.equal(
    await page.getByLabel("建议改为").inputValue(),
    fact.replace("\r\n", "\n"),
  );
  await page.getByLabel("建议改为").fill("九点开始营业。");
  await page.getByRole("button", { name: "保存纠错建议" }).click();
  await page.getByText("已记录纠错建议").waitFor();
  assert.deepEqual(saved[0], {
    created_at: recorded,
    id: correctionId,
    name,
    kind: "restaurant",
    description_quote: quote,
    source_name: "public",
    report_id: reportId,
    target_id: targetId,
    mention_index: 1,
    source_id: "public",
    source_version_id: "v2",
    source_quote: fact,
    suggestion: "九点开始营业。",
  });
  await openClaim();
  await page.getByText(fact, { exact: true }).waitFor();
  assert.equal(sourceReads, before + 1);
  assert.deepEqual(posts, [reports, chats, messages, corrections]);
  const targets = fixtures["/projects/project"].settings.measurement_targets;
  targets.unshift({ kind: "brand", name, aliases: [] });
  await openReport(retestId);
  await page.waitForURL(
    (url) => url.searchParams.get("rankReport") === retestId,
  );
  const focus = page.getByLabel("查看关注对象");
  const selectRestaurant = () =>
    focus.selectOption({ label: `${name} · 餐馆` });
  if (width === 390) await selectRestaurant();
  await page.getByLabel("对比早期报告").selectOption(reportId);
  await page.waitForURL(
    (url) =>
      url.searchParams.get("rankReport") === retestId &&
      url.searchParams.get("baseline") === reportId,
  );
  if (width !== 390) await selectRestaurant();
  for (const first of [true, false]) {
    if (!first) {
      targets.splice(1, 0, {
        kind: "restaurant",
        name: "示例小馆",
        aliases: [],
      });
      await page.reload();
    }
    const link = page.getByText("核对 1 条纠错建议与同题回答");
    await link.click();
    assert.equal(await focus.evaluate((el) => el.selectedIndex), first ? 1 : 2);
    assert.equal(
      page.url(),
      `${workspace}/reports?rankReport=${retestId}&baseline=${reportId}`,
    );
    const evidence = link.locator("..");
    const check = evidence.getByRole("button", { name: "用 AI 核对复测结果" });
    if (first) await check.click();
    await evidence.getByText("AI 核对：已纠正").waitFor();
    await evidence.getByText("开门时间与营业说明一致。").waitFor();
    for (const sentence of [quote, fact, updated])
      assert.equal(
        await evidence.getByText(sentence, { exact: true }).count(),
        1,
      );
    assert.equal(await check.count(), 0);
    assert.deepEqual(posts, [reports, chats, messages, corrections, assess]);
  }
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByRole("button", { name: "追问这条结论" }).click();
  await page.getByText("已选复测结论", { exact: true }).waitFor();
  assert.equal(
    page.url(),
    `${workspace}/chat?measurementReport=${retestId}&measurementQuestionTarget=${retestTargetId}&measurementCorrection=${correctionId}`,
  );
  const composer = page.getByLabel("输入任务");
  await page.waitForFunction(() => document.querySelector("textarea")?.value);
  assert.match(await composer.inputValue(), /复测原句/);
  assert.deepEqual(posts, [reports, chats, messages, corrections, assess]);
  const followUp = "哪句回答能确认周末也在九点开门？";
  await composer.fill(followUp);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.waitForURL(`${workspace}/chat/${conversation.id}`);
  assert.deepEqual(posts, [
    reports,
    chats,
    messages,
    corrections,
    assess,
    chats,
    messages,
  ]);
  assert.equal(message.content, followUp);
  assert.deepEqual(message.metadata, {
    measurement_report: {
      report_id: retestId,
      question_target_id: retestTargetId,
      correction_id: correctionId,
    },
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

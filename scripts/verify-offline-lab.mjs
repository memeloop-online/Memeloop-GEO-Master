import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium } = createRequire(
  new URL("../packages/browser-runner/package.json", import.meta.url),
)("playwright");
const url = new URL("../apps/web/dist-lab/index.html", import.meta.url);
const browser = await chromium.launch();
try {
  for (const [kind, width, en] of [
    ["restaurant", 390, false],
    ["product", 1360, true],
  ]) {
    const page = await browser.newPage({
      offline: true,
      locale: "zh-CN",
      viewport: { width, height: 900 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) errors.push("External request");
    });
    await page.goto(url.href);
    if (en) await page.getByRole("button", { name: "English" }).click();
    await page.locator("header select").selectOption(kind);
    await page
      .getByRole("heading", { name: en ? /Moss Vale L2/ : /云汀小馆/ })
      .first()
      .waitFor();
    const byPlatform = page.getByRole("region", {
      name: en ? "Recommendation rate by platform" : "按平台看推荐率",
    });
    const rows = byPlatform.locator("summary");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    for (const row of await rows.all())
      assert.match(await row.innerText(), /33\.3% \(1\/3\)/);
    await page
      .getByRole("button", {
        name: en ? "Complete both pages and retest" : "补齐两页并复测",
      })
      .click();
    await rows.filter({ hasText: "100% (3/3)" }).nth(1).waitFor();
    assert.equal(await rows.count(), 2);
    const options = page.getByRole("region", {
      name: en
        ? "Which page earns more recommendations?"
        : "改哪一页能多获推荐？",
    });
    assert.deepEqual(await options.locator("summary b").allTextContents(), [
      "4/6",
      "4/6",
      "6/6",
    ]);
    assert.ok(
      await options.evaluate((panel) => {
        const { top, bottom } = panel.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      }),
      `Page comparisons should fit the first viewport at ${width}px`,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`Offline ${kind}: two platforms verified at ${width}px`);
  }
} finally {
  await browser.close();
}

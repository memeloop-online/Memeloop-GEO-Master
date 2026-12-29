import { StrictMode } from "react";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import ExperimentPage from "./ExperimentPage";

function openLab() {
  return render(
    <StrictMode>
      <FluentProvider theme={webLightTheme}>
        <textarea id="listing" aria-label="Outside the lab" />
        <ExperimentPage />
      </FluentProvider>
    </StrictMode>,
  );
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("zh-CN");
});

it("runs locally, keeps edits per language and forgets them on unmount", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = openLab();
  const listing = await screen.findByLabelText("第三方目录");
  expect(screen.getByText("主动推荐率").nextElementSibling).toHaveTextContent(
    "33.3% (2/6)",
  );
  const intent = screen.getByRole("region", { name: "按提问意图看推荐率" });
  expect(intent).toHaveTextContent("25% (1/4)");
  expect(intent).toHaveTextContent("50% (1/2)");
  expect(screen.queryByRole("region", { name: "按市场看推荐率" })).toBeNull();
  const baseline = (listing as HTMLTextAreaElement).value;
  expect(screen.queryByRole("button", { name: "English" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "去补目录资料" }));
  expect(listing).toHaveFocus();
  fireEvent.change(listing, { target: { value: "Local edit" } });
  fireEvent.click(screen.getByRole("button", { name: "模拟复测" }));
  expect(await screen.findByText(/第 1 次复测/)).toBeVisible();

  await act(() => i18n.changeLanguage("en"));
  expect(await screen.findByLabelText("Third-party listing")).not.toHaveValue(
    "Local edit",
  );
  await act(() => i18n.changeLanguage("zh-CN"));
  expect(await screen.findByLabelText("第三方目录")).toHaveValue("Local edit");
  view.unmount();

  openLab();
  expect(await screen.findByLabelText("第三方目录")).toHaveValue(baseline);
  expect(screen.queryByText(/第 1 次复测/)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps manual edits when completing both pages for a retest", async () => {
  openLab();
  const page = await screen.findByLabelText<HTMLTextAreaElement>("官网介绍");
  const edited = `${page.value}\n已有服务说明`;
  fireEvent.change(page, { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: "补齐两页并复测" }));
  expect(await screen.findByText("+66.7 个百分点")).toBeVisible();
  expect(screen.getByRole("heading", { name: "演练结果" })).toHaveFocus();
  const variants = within(
    screen.getByRole("region", { name: "改哪一页能多获推荐？" }),
  );
  expect(variants.getAllByText("4/6")).toHaveLength(2);
  expect(variants.getByText("6/6")).toBeVisible();
  const website = variants.getByText("只改官网");
  fireEvent.click(website);
  const changes = within(website.closest("details")!);
  expect(changes.getAllByText("新增推荐 · Fern Lab")).toHaveLength(2);
  expect(changes.getByText(/8人聚餐想坐包间/)).toBeVisible();
  expect(page.value).toContain(edited);
  expect(screen.queryByRole("button", { name: "补齐两页并复测" })).toBeNull();
});

it("compares the same listing answer before and after an isolated correction", async () => {
  openLab();
  const card = within(
    await screen.findByRole("region", { name: "目录信息核对" }),
  );
  expect(card.getByText("回答引用了旧信息")).toBeVisible();
  expect(card.getByText(/第 2 版/)).toHaveTextContent("22:45");
  const listing = screen.getByLabelText<HTMLTextAreaElement>("第三方目录");
  fireEvent.change(listing, {
    target: { value: `${listing.value}\n保留备注` },
  });
  fireEvent.click(card.getByRole("button", { name: "更正目录并复测" }));
  expect(await card.findByText("回答与资料一致")).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "改哪一页能多获推荐？" }),
  ).toBeNull();
  expect(screen.getByRole("region", { name: "目录信息核对" })).toHaveFocus();
  const compare = screen.getByText("对照前后原句 · 1 份回答有变化");
  fireEvent.click(compare);
  const pair = within(
    await within(compare.closest("details")!).findByRole("article"),
  );
  expect(pair.getByText(/Dune Lab/)).toBeVisible();
  expect(pair.getByText(/22:15/)).toBeVisible();
  expect(pair.getByText(/22:45/)).toBeVisible();
  expect(card.getByText(/^基线 · /)).toHaveTextContent("22:15");
  expect(card.getByText(/^本次 · /)).toHaveTextContent("22:45");
  expect(listing.value).toContain("保留备注");
  expect(listing.value).not.toContain("22:15");
  fireEvent.click(screen.getByRole("button", { name: "上一次结果" }));
  expect(await card.findByText("回答引用了旧信息")).toBeVisible();
  expect(compare).not.toBeInTheDocument();
});

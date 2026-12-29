import { StrictMode } from "react";
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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
  expect(page.value).toContain(edited);
  expect(screen.queryByRole("button", { name: "补齐两页并复测" })).toBeNull();
});

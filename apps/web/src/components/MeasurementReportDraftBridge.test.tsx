import { StrictMode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import {
  MeasurementReportDraftBridge,
  measurementReportReference,
} from "./MeasurementReportDraftBridge";

const composer = vi.hoisted(() => ({
  getState: vi.fn(),
  setText: vi.fn(),
  send: vi.fn(),
}));
vi.mock("@memeloop/react-ui/chat", () => ({ useAui: () => ({ composer }) }));

const report_id = "11111111-2222-4333-8444-555555555555";
const question_target_id = "66666666-7777-4888-8999-000000000000";
const attempt_id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const report = `?measurementReport=${report_id}`;
const question = `${report}&measurementQuestionTarget=${question_target_id}`;
const correction_id = "a1".repeat(32);
const assessment = `${question}&measurementCorrection=${correction_id}`;
const pick = `${question}&measurementAttempt=${attempt_id}&measurementRecommendationKind=product&measurementRecommendationOrder=3`;
const page = `${pick}&measurementCitationIndex=0`;

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await i18n.changeLanguage("zh-CN");
});

it("carries the saved occurrence and original zero-based citation", () => {
  expect(measurementReportReference(report)).toEqual({ report_id });
  expect(measurementReportReference(question)).toEqual({
    report_id,
    question_target_id,
  });
  expect(measurementReportReference(assessment)).toEqual({
    report_id,
    question_target_id,
    correction_id,
  });
  expect(measurementReportReference(page)).toEqual({
    report_id,
    question_target_id,
    recommendation: {
      attempt_id,
      kind: "product",
      mention_order: 3,
      citation_index: 0,
    },
  });
  expect(
    measurementReportReference(pick.replace(attempt_id, "none"))
      ?.recommendation,
  ).toEqual({
    attempt_id: null,
    kind: "product",
    mention_order: 3,
  });
});

it("keeps incomplete selections out of the composer", () => {
  for (const search of [
    "",
    "?measurementReport=bad",
    `${report}&measurementPlan=${report_id}`,
    question.replace(question_target_id, "invalid"),
    pick.replace(question, report),
    pick.replace(attempt_id, "invalid"),
    pick.replace("Kind=product", "Kind=unknown"),
    pick.replace("Order=3", "Order=0"),
    pick.replace("Order=3", "Order=1.5"),
    `${question}&measurementCitationIndex=0`,
    `${pick}&measurementCitationIndex=-1`,
    `${report}&measurementCorrection=${correction_id}`,
    `${pick}&measurementCorrection=${correction_id}`,
    `${assessment}&measurementCitationIndex=0`,
    `${assessment}&measurementCorrection=${"b".repeat(64)}`,
    assessment.replace(correction_id, correction_id.toUpperCase()),
    assessment.slice(0, -1),
    `${assessment}1`,
  ])
    expect(measurementReportReference(search)).toBeUndefined();
});

it.each(["zh-CN", "en"])(
  "shows editable plain-language questions in %s",
  async (language) => {
    await i18n.changeLanguage(language);
    composer.getState.mockReturnValue({ text: "" });
    for (const [query, key] of [
      [report, "report"],
      [question, "question"],
      [assessment, "assessment"],
      [pick, "recommendation"],
      [page, "page"],
    ]) {
      const view = render(
        <StrictMode>
          <MeasurementReportDraftBridge
            report={measurementReportReference(query)!}
          />
        </StrictMode>,
      );
      expect(composer.setText).toHaveBeenCalledOnce();
      const draft = composer.setText.mock.calls[0][0];
      expect(draft).toBe(i18n.t(`measurementReportChat:draft.${key}`));
      expect(draft).not.toMatch(
        /target_id|attempt_id|mention_order|correction_id|[0-9a-f]{8}-|[0-9a-f]{64}/,
      );
      expect(draft).toMatch(/[?？]/);
      expect(composer.send).not.toHaveBeenCalled();
      view.unmount();
      vi.clearAllMocks();
    }
  },
);

it.each(["zh-CN", "en"])(
  "quotes the selected claim in an editable company knowledge check in %s",
  async (language) => {
    await i18n.changeLanguage(language);
    composer.getState.mockReturnValue({ text: "" });
    const description_quote = 'Item A: "lightweight" & portable.';
    render(
      <MeasurementReportDraftBridge
        report={measurementReportReference(question)!}
        verifyMention={{ name: "Item A", kind: "product", description_quote }}
      />,
    );
    const draft = composer.setText.mock.calls[0][0];
    expect(draft).toContain(
      language === "en" ? "company documents" : "企业资料",
    );
    expect(draft).toContain(language === "en" ? "Product" : "产品");
    expect(draft).toContain(JSON.stringify(description_quote));
    expect(composer.send).not.toHaveBeenCalled();
  },
);

it.each(["User's own draft", " "])(
  "preserves a native draft through rerenders: %j",
  async (text) => {
    composer.getState.mockReturnValue({ text });
    const view = render(
      <MeasurementReportDraftBridge report={{ report_id }} />,
    );
    composer.getState.mockReturnValue({ text: "" });
    await act(() => i18n.changeLanguage("en"));
    view.rerender(
      <MeasurementReportDraftBridge
        report={measurementReportReference(assessment)!}
      />,
    );
    expect(composer.setText).not.toHaveBeenCalled();
    expect(composer.send).not.toHaveBeenCalled();
  },
);

it.each(["inspect", "owned", "listing", "editor", "community"] as const)(
  "prepares a page-specific %s draft for the current business",
  (action) => {
    composer.getState.mockReturnValue({ text: "" });
    render(
      <MeasurementReportDraftBridge
        report={measurementReportReference(page)!}
        focus="甲店"
        action={action}
      />,
    );
    const draft = composer.setText.mock.calls[0][0];
    expect(draft).toContain("甲店");
    expect(draft).toContain(i18n.t(`measurementReportChat:followUp.${action}`));
    expect(composer.send).not.toHaveBeenCalled();
  },
);

it("updates only the untouched suggestion when changing the focus or removing the reference", () => {
  let text = "";
  composer.getState.mockImplementation(() => ({ text }));
  composer.setText.mockImplementation((value: string) => {
    text = value;
  });
  const draft = (focus: string) => (
    <MeasurementReportDraftBridge
      report={measurementReportReference(page)!}
      focus={focus}
    />
  );
  const view = render(draft("甲店"));
  expect(text).toContain("甲店");
  view.rerender(draft("乙店"));
  expect(text).toContain("乙店");
  expect(text).not.toContain("甲店");
  view.unmount();
  expect(text).toBe("");
  const edited = render(draft("甲店"));
  text = "哪些菜单适合两人？";
  edited.unmount();
  expect(text).toBe("哪些菜单适合两人？");
});

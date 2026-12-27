import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import i18n from "../i18n";
import { scenario, simulate } from "../lab/simulate";
import { MeasurementImpact } from "./MeasurementImpact";

it("keeps matched complete mentions when recommendation evidence is unavailable", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, tracked, baseline, suggested } = scenario("product", false);
  const before = simulate("product", false, baseline, "normal")[1];
  const current = simulate("product", false, suggested, "normal")[1];
  render(
    <MeasurementImpact
      target={target}
      tracked={tracked}
      baseline={[{ ...before, recommendations: null }]}
      samples={[current]}
    />,
  );
  const peers = screen.getByText("同类对比").parentElement!;
  expect(peers).toHaveTextContent("提及率 0% (0/1) → 100% (1/1)");
  expect(peers).toHaveTextContent("组内推荐份额 — → —");
  expect(screen.queryByText(/请选择含有相同问题/)).toBeNull();
});

it("shows the same peer set, matched rates and original wording for each peer", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, tracked, baseline, suggested } = scenario("product", false);
  const before = simulate("product", false, baseline, "normal");
  const after = simulate("product", false, suggested, "normal");
  render(
    <MeasurementImpact
      target={target}
      tracked={[...tracked, { ...target, name: "Unrelated", kind: "service" }]}
      samples={after}
      baseline={before}
    />,
  );
  const peers = screen.getByText("同类对比").parentElement!;
  expect(peers).toHaveTextContent("25% (2/8) → 50% (6/12)");
  expect(peers).toHaveTextContent("75% (6/8) → 50% (6/12)");
  expect(peers).toHaveTextContent("提及率 66.7% (4/6) → 100% (6/6)");
  expect(peers).not.toHaveTextContent("Unrelated");
  const excerpt = after[0].observation!.raw_answer.split("\n")[0];
  expect(peers).not.toHaveTextContent(excerpt);
  fireEvent.click(screen.getByText(`${target.name} · 查看本次 6 条原文`));
  await waitFor(() => expect(peers).toHaveTextContent(excerpt));
});

it("leads with questions without the name only when the report includes named questions", async () => {
  await i18n.changeLanguage("zh-CN");
  const { target, suggested } = scenario("restaurant", false);
  const [first, second] = simulate("restaurant", false, suggested, "normal");
  const named = {
    ...first,
    conditions: { ...first.conditions, question: `${target.name}怎么样？` },
  };
  const view = render(<MeasurementImpact target={target} samples={[first]} />);
  expect(screen.getByText("推荐率")).toBeInTheDocument();
  expect(screen.queryByText("主动推荐率")).toBeNull();

  const mixed = [named, second];
  view.rerender(
    <MeasurementImpact target={target} samples={mixed} baseline={mixed} />,
  );
  expect(screen.getAllByRole("term")[0]).toHaveTextContent("主动推荐率");
  expect(screen.getByText("点名后的推荐率")).toBeInTheDocument();
  expect(screen.getByText("总推荐率 0 个百分点")).toBeInTheDocument();
  expect(screen.getByText("总推荐率").nextElementSibling).toHaveTextContent(
    "100% (2/2) → 100% (2/2)",
  );
  view.rerender(<MeasurementImpact target={target} samples={[named]} />);
  expect(screen.getByText("主动推荐率").nextElementSibling).toHaveTextContent(
    "—",
  );
});

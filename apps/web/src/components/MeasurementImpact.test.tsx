import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import i18n from "../i18n";
import { scenario, simulate } from "../lab/simulate";
import { MeasurementImpact } from "./MeasurementImpact";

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

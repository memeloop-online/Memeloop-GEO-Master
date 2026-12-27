import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QuestionSubject } from "../api/questions";
import i18n from "../i18n";
import { QuestionSubjects } from "./QuestionSubjects";

function Editor({
  text,
  initial,
}: {
  text: string;
  initial?: QuestionSubject[];
}) {
  const [value, setValue] = useState(initial);
  return <QuestionSubjects text={text} value={value} onChange={setValue} />;
}

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("zh-CN");
});

it("selects and types exact names, rejects duplicates and removes subjects independently", async () => {
  const user = userEvent.setup();
  render(<Editor text="云汀和芦湾哪家适合聚餐？" />);
  const click = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  expect(screen.getByText("是否点名：待判断")).toBeVisible();
  await click("添加点名对象");
  const question = screen.getByLabelText("选中原问中的名称，或在下方输入");
  await user.click(question);
  fireEvent.select(question, {
    target: { selectionStart: 0, selectionEnd: 2 },
  });
  expect(screen.getByLabelText("原文中的名称")).toHaveValue("云汀");
  expect(screen.getByRole("button", { name: "添加" })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("类型"), "restaurant");
  await click("添加");

  await click("添加点名对象");
  const name = screen.getByLabelText("原文中的名称");
  await user.selectOptions(screen.getByLabelText("类型"), "restaurant");
  await user.type(name, "云汀");
  expect(screen.getByText("已添加这个对象。")).toBeVisible();
  await user.type(name, "餐馆");
  expect(screen.getByRole("button", { name: "添加" })).toBeDisabled();
  await user.clear(name);
  await user.type(name, "芦湾");
  await click("添加");
  await click("移除 云汀 (餐馆)");
  expect(screen.getByText("芦湾 (餐馆)")).toBeVisible();
  await click("移除 芦湾 (餐馆)");
  expect(screen.getByText("是否点名：待判断")).toBeVisible();
});

it("corrects a landmark to an open question and can reset the assessment", async () => {
  await i18n.changeLanguage("en");
  const user = userEvent.setup();
  render(
    <Editor
      text="Where can I eat near Quay Square?"
      initial={[{ name: "Quay", kind: "restaurant" }]}
    />,
  );
  expect(screen.getByText("Quay (Restaurant)")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Mark as open question" }),
  );
  expect(screen.getByText("Open question")).toBeVisible();
  expect(screen.queryByText("Quay (Restaurant)")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear assessment" }));
  expect(screen.getByText("Named subjects: awaiting review")).toBeVisible();
});

it("keeps unassessed questions silent and shows saved subjects without controls", () => {
  const text = "松灯和云灯怎么选？";
  const { container, rerender } = render(
    <QuestionSubjects text={text} value={undefined} />,
  );
  expect(container).toBeEmptyDOMElement();
  rerender(<QuestionSubjects text={text} value={[]} />);
  expect(screen.getByText("开放提问")).toBeVisible();
  rerender(
    <QuestionSubjects
      text={text}
      value={[
        { name: "松灯", kind: "product" },
        { name: "云灯", kind: "brand" },
      ]}
    />,
  );
  expect(container).toHaveTextContent("点名对象：松灯 (产品) · 云灯 (品牌)");
  expect(screen.queryByRole("button")).toBeNull();
});

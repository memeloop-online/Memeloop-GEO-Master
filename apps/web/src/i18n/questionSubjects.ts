import i18n from "./index";

const messages = {
  "zh-CN": {
    title: "问题中的点名对象",
    pending: "是否点名：待判断",
    open: "开放提问",
    named: "点名对象：",
    hint: "标出顾客明确询问或比较的对象。问附近有哪些选择时，选“开放提问”。",
    markOpen: "标为开放提问",
    reset: "改为待判断",
    add: "添加点名对象",
    select: "选中原问中的名称，或在下方输入",
    name: "原文中的名称",
    chooseKind: "选择类型",
    mismatch: "请使用原问中出现的完整字词。",
    duplicate: "已添加这个对象。",
    confirm: "添加",
    cancel: "取消",
    remove: "移除",
    removeSubject: "移除 {{subject}}",
  },
  en: {
    title: "Subjects named in the question",
    pending: "Named subjects: awaiting review",
    open: "Open question",
    named: "Named subjects: ",
    hint: "Mark the options the customer asks about or compares. For a search near a landmark, choose “Open question”.",
    markOpen: "Mark as open question",
    reset: "Clear assessment",
    add: "Add named subject",
    select: "Select a name in the question or type it below",
    name: "Name as written",
    chooseKind: "Select a type",
    mismatch: "Use the exact wording from the question.",
    duplicate: "This subject is already listed.",
    confirm: "Add",
    cancel: "Cancel",
    remove: "Remove",
    removeSubject: "Remove {{subject}}",
  },
};

for (const [locale, bundle] of Object.entries(messages))
  i18n.addResourceBundle(locale, "questionSubjects", bundle);

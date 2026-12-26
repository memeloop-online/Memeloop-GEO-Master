import i18n from "./index";

const translations = {
  "zh-CN": {
    source:
      "从这条引用看，AI 看重哪些信息？我该优先补充什么？请给出具体写法和需要核实的事实。",
    removeSource: "移除引用",
    selectedSource: "引用来源：{{host}}",
    selectedPlan: "本次测量",
    askSource: "问 AI 怎么改",
    askAbout: "针对 {{host}} 的引用询问 AI",
    request: "分析这次测量，看看我的产品表现，以及值得优先补充的内容和渠道。",
  },
  en: {
    source:
      "What mattered to AI in this citation? Suggest a specific edit and the facts I should check first.",
    removeSource: "Remove citation",
    selectedSource: "Cited site: {{host}}",
    selectedPlan: "Selected measurement",
    askSource: "Ask AI for edits",
    askAbout: "Ask AI about the citation from {{host}}",
    request:
      "Analyze this measurement: how did my product perform, and which content and channels should I prioritize?",
  },
};

for (const [language, translation] of Object.entries(translations)) {
  i18n.addResourceBundle(
    language,
    "measurementPlanChat",
    translation,
    true,
    true,
  );
}

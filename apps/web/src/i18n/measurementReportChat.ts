import i18n from "./index";

const translations = {
  "zh-CN": {
    focus: "我想提升「{{name}}」在 AI 推荐中的表现。",
    selected: {
      report: "已选测量报告",
      question: "已选报告中的问题",
      recommendation: "已选推荐原文",
      page: "已选引用页面",
    },
    draft: {
      report: "AI 推荐了谁？我的产品表现如何，最值得先改哪两处？",
      question: "针对这道问题，AI 更常推荐谁？请结合原话说说我可以怎样改进。",
      recommendation:
        "AI 为什么推荐它？请结合原话和引用，指出我可以补充的关键信息。",
      page: "这个页面支持了哪条推荐理由？请给我一段改写示例，标出需要核实的事实。",
    },
    remove: "移除引用",
  },
  en: {
    focus: "I want to improve how often AI recommends {{name}}. ",
    selected: {
      report: "Measurement report attached",
      question: "Report question attached",
      recommendation: "Recommendation attached",
      page: "Cited page attached",
    },
    draft: {
      report:
        "Who did AI recommend? How did my product compare, and what should I improve first?",
      question:
        "Who gets recommended most for this question? Use the original answers to suggest improvements.",
      recommendation:
        "Why did AI recommend this option? Use the excerpt and citations to suggest facts I could add.",
      page: "Which part of the recommendation did this page support? Suggest a rewrite and flag facts to verify.",
    },
    remove: "Remove reference",
  },
};

for (const [language, translation] of Object.entries(translations))
  i18n.addResourceBundle(language, "measurementReportChat", translation);

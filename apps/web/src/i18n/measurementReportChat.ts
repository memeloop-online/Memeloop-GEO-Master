import i18n from "./index";

const translations = {
  "zh-CN": {
    focus: "我想提升「{{name}}」在 AI 推荐中的表现。",
    verify:
      "请用企业资料核实 AI 对{{kind}}「{{name}}」的这条描述：{{quote}}。列出依据、需要补充的资料和建议改写。",
    followUp: {
      inspect:
        "这条推荐提到了哪些事实？请根据已保存的回答，列出我打开引用页后要核对的内容，以及怎样找到维护方和修改入口。",
      owned:
        "这条推荐看重哪些条件？请为我的官网写一段改写示例，标出要核实的数据和出处。",
      listing:
        "对照这条推荐，我的目录条目该补哪些字段？请列出待核实的资料，起草一份纠错申请。",
      editor:
        "结合这条推荐，哪些事实值得补充？请给作者写一封简短的更正或补充邮件，标出需要我提供的依据。",
      community:
        "这道问题背后的需求是什么？请结合推荐原话，起草一条说明身份、适用条件和局限的回复，标出待核实之处。",
    },
    selected: {
      report: "已选测量报告",
      question: "已选报告中的问题",
      assessment: "已选复测结论",
      recommendation: "已选推荐原文",
      page: "已选引用页面",
    },
    draft: {
      report: "AI 推荐了谁？我的产品表现如何，最值得先改哪两处？",
      question: "针对这道问题，AI 更常推荐谁？请结合原话说说我可以怎样改进。",
      assessment:
        "为什么得出这条结论？请对照原回答、当时的资料和复测原句说明。",
      recommendation:
        "AI 为什么推荐它？请结合原话和引用，指出我可以补充的关键信息。",
      page: "这个页面支持了哪条推荐理由？请给我一段改写示例，标出需要核实的事实。",
    },
    remove: "移除引用",
  },
  en: {
    focus: "I want to improve how often AI recommends {{name}}. ",
    verify:
      "Check this AI description of {{name}} ({{kind}}) against our company documents: {{quote}}. Cite the evidence, identify gaps, and suggest a correction.",
    followUp: {
      inspect:
        "What claims does the saved answer make? List what to check when I open the cited page and how to find who maintains it and where to request changes.",
      owned:
        "Which criteria drove this recommendation? Draft a rewrite for my site and flag facts and sources to verify.",
      listing:
        "Which fields should I add to my listing based on this recommendation? List the facts to check and draft a correction request.",
      editor:
        "Which facts could clarify the recommendation? Draft a short email to the author and flag the evidence I should supply.",
      community:
        "What does the person asking this question need? Draft a reply that explains my connection, fit and limitations, and flag any facts to check.",
    },
    selected: {
      report: "Measurement report attached",
      question: "Report question attached",
      assessment: "Retest finding attached",
      recommendation: "Recommendation attached",
      page: "Cited page attached",
    },
    draft: {
      report:
        "Who did AI recommend? How did my product compare, and what should I improve first?",
      question:
        "Who gets recommended most for this question? Use the original answers to suggest improvements.",
      assessment:
        "Why this finding? Compare the original answer, the source at the time and the retest wording.",
      recommendation:
        "Why did AI recommend this option? Use the excerpt and citations to suggest facts I could add.",
      page: "Which part of the recommendation did this page support? Suggest a rewrite and flag facts to verify.",
    },
    remove: "Remove reference",
  },
};

for (const [language, translation] of Object.entries(translations))
  i18n.addResourceBundle(language, "measurementReportChat", translation);

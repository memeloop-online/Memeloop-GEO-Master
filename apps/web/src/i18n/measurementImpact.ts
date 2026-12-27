import i18n from "./index";

const messages = {
  "zh-CN": {
    summary: "{{name}} · 直接推荐",
    recommended: "推荐率",
    overall: "总推荐率",
    peers: "同类对比",
    mentions: "AI 如何描述你",
    mentionRate: "提及率",
    share: "组内推荐份额",
    quotes: "{{name}} · 查看本次 {{count}} 条原文",
    excerptOnly: "补充原文，单独列示",
    moreQuotes: "查看更多原文",
    noPicks: "推荐率待两期推荐清单齐全后计算。",
    shareBasis:
      "份额按这组关注对象的推荐总次数计算。每份回答对每个对象计一次。",
    mentionBasis: "提及率按提取完整的回答计算。展开可查看 AI 的描述和态度。",
    withoutName: "主动推荐率",
    withName: "点名后的推荐率",
    questionGrouping: "提问中出现名称或别名算点名，其余问题用来衡量主动推荐。",
    first: "明确排名中居首",
    cited: "推荐附带引用",
    citationChanges: "哪些页面的引用变了？",
    citationBasis: "按同一问题与平台逐条对比，统计推荐该对象时引用的页面。",
    questionReach: "覆盖问题 {{before}} → {{after}}",
    lost: "流失 {{count}} 次 · 查看基线原文",
    gained: "新增 {{count}} 次 · 查看本次原文",
    retained: "持续引用 {{count}} 次 · 查看本次原文",
    morePages: "查看更多页面",
    coverage: "{{valid}} / {{total}} 份回答可判定",
    gaps: "优先跟进的页面",
    gap: "{{answers}} 次回答 · {{questions}} 个问题 · {{providers}} 个平台",
    example: "「{{name}}」获推荐的依据",
    followUp: "跟进方式",
    sampleQuestion: "查看追问示例",
    method: {
      inspect: "先核对原页",
      owned: "更新官网",
      listing: "补充目录资料",
      editor: "联系编辑",
      community: "参与讨论",
    },
    action: {
      inspect:
        "打开原页，找到支持这条推荐的段落。看清作者和更新入口，再选跟进方式。",
      owned:
        "对照推荐理由，在官网补上适用条件、具体参数和出处。页面收录后，用原问题复测。",
      listing:
        "找到自己的店铺或产品条目，核对关键字段。补齐缺项，附上官网依据申请纠错。",
      editor:
        "标出原页中的相关段落，准备一条可核实的补充事实和出处，发给作者或编辑。",
      community:
        "从提问者的具体需求写起，说明身份、适用场景和局限，附上可核对的资料。",
    },
    edit: { owned: "去改官网内容", listing: "去补目录资料" },
    analyze: "问 AI 如何改进",
    more: "展开其余 {{count}} 个页面",
    compare: "对比早期报告",
    choose: "选择基线",
    loading: "正在读取基线…",
    failed: "基线读取失败，请重新选择。",
    paired: "同条件复测 · {{count}} 对回答",
    excluded: "另有基线 {{left}} 条、本次 {{right}} 条缺测或条件不同。",
    none: "请选择含有相同问题、版本和平台设置的报告。",
    pp: "{{value}} 个百分点",
    order: "基线 → 本次",
    tally: "分母：有效回答；首位率只看有明确名次的推荐。",
    seo: "该页也出现在 {{engine}} 的自然搜索第 {{rank}} 位",
  },
  en: {
    summary: "Direct recommendations · {{name}}",
    recommended: "Recommendation rate",
    overall: "Overall recommendation rate",
    peers: "Peer comparison",
    mentions: "How AI describes you",
    mentionRate: "Mention rate",
    share: "Share of recommendations",
    quotes: "{{name}} · See current excerpts ({{count}})",
    excerptOnly: "Additional excerpt · outside the rate",
    moreQuotes: "Show more excerpts",
    noPicks: "Recommendation rates require verified lists for both periods.",
    shareBasis:
      "Share is based on recommendations for these tracked peers. Each answer counts once per peer.",
    mentionBasis:
      "Mention rates use complete extractions. Expand to see the wording and tone of AI answers.",
    withoutName: "Unprompted recommendation rate",
    withName: "Recommendation rate when named",
    questionGrouping:
      "Questions that mention the name or an alias count as named. The rest measure unprompted recommendations.",
    first: "First among ranked answers",
    cited: "Cited recommendations",
    citationChanges: "Which pages gained or lost citations?",
    citationBasis:
      "Matched answers by question and platform, counting pages cited in recommendations for this target.",
    questionReach: "Questions covered: {{before}} → {{after}}",
    lost: "Lost: {{count}} · See baseline excerpts",
    gained: "Gained: {{count}} · See current excerpts",
    retained: "Retained: {{count}} · See current excerpts",
    morePages: "Show more pages",
    coverage: "{{valid}} of {{total}} answers assessed",
    gaps: "Pages to prioritize",
    gap: "{{answers}} answers · {{questions}} questions · {{providers}} platforms",
    example: "Why AI recommended {{name}}",
    followUp: "Next step",
    sampleQuestion: "See a sample question",
    method: {
      inspect: "Review the page",
      owned: "Update my site",
      listing: "Update my listing",
      editor: "Contact the editor",
      community: "Join the discussion",
    },
    action: {
      inspect:
        "Find the passage behind the recommendation. Check who maintains the page and how to request a change.",
      owned:
        "Add relevant specifications, conditions and sources to your site. Repeat the question after the update is indexed.",
      listing:
        "Check your product or business listing, fill in missing fields and link to your site when requesting corrections.",
      editor:
        "Identify the relevant passage and send the author or editor one verifiable fact with its source.",
      community:
        "Address the original question, explain your connection and describe where your offer fits and falls short. Link to evidence.",
    },
    edit: { owned: "Edit my site", listing: "Edit my listing" },
    analyze: "Ask AI how to improve",
    more: "Show {{count}} more pages",
    compare: "Compare with an earlier report",
    choose: "Select a baseline",
    loading: "Loading baseline…",
    failed: "Could not load this baseline. Choose another report.",
    paired: "Matched answers · {{count}} pairs",
    excluded: "Missing or unmatched: {{left}} baseline, {{right}} current.",
    none: "Choose a report with matching questions, versions and platform settings.",
    pp: "{{value}} pp",
    order: "Baseline → Current",
    tally:
      "Rates use assessed answers. First place uses explicitly ranked recommendations.",
    seo: "Also ranked #{{rank}} in {{engine}} organic results",
  },
};

for (const [locale, bundle] of Object.entries(messages))
  i18n.addResourceBundle(locale, "measurementImpact", bundle);

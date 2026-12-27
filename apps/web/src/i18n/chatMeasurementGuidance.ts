import i18n from "./index";

const zh = {
  title: "客户问 AI 时，会推荐你的产品或店铺吗？",
  description:
    "输入产品名、店名或品类，看看 AI 推荐谁、怎么评价、引用了哪些网页。",
  hint: "直接提问，或选一个方向。",
  tryExample: "用样例试一次复测",
  exampleTitle: "模拟复测",
  loadingExample: "正在打开示例",
  closeExample: "返回对话",
  placeholder: "输入你的产品、店铺或想测量的问题…",
  examples: {
    product: {
      title: "选购推荐",
      detail: "我的产品入选了吗？排第几？",
      task: "请只用品类和需求提问，看看 AI 推荐哪些产品、我的产品是否入选，以及推荐理由和明确给出的排名。",
    },
    shop: {
      title: "顾客找店",
      detail: "顾客在附近找店，能发现我吗？",
      task: "请只用地区和店铺类型提问，看看 AI 推荐哪些店、我的店是否入选，以及推荐理由。",
    },
    perception: {
      title: "点名了解",
      detail: "AI 怎么介绍我？优点和局限是什么？",
      task: "请用这个名称直接提问，看看 AI 如何评价它，列出优点、局限和引用依据。",
    },
    sources: {
      title: "推荐来源",
      detail: "哪些网站值得我优先更新内容？",
      task: "请测量 AI 推荐谁、引用了哪些网页，结合引用内容告诉我优先在哪些渠道补充什么信息。",
    },
  },
} as const;

const en = {
  title: "Will AI recommend your product or store?",
  description:
    "Enter a product, store, or category to see who AI recommends, why, and which pages it cites.",
  hint: "Ask a question or pick a focus.",
  tryExample: "Try a sample comparison",
  exampleTitle: "Simulated comparison",
  loadingExample: "Opening the example",
  closeExample: "Back to chat",
  placeholder: "Enter your product, store, or a question to measure…",
  examples: {
    product: {
      title: "Buying recommendations",
      detail: "Does my product make the list? Where does it rank?",
      task: "Ask about the category and buying needs alone. Show which products AI recommends, whether mine appears, why, and any explicit rankings.",
    },
    shop: {
      title: "Local discovery",
      detail: "Can local customers find my store?",
      task: "Ask about the area and type of store alone. Show which stores AI recommends, whether mine appears, and why.",
    },
    perception: {
      title: "Ask by name",
      detail: "What strengths and limitations does AI describe?",
      task: "Ask about this name directly. Show how AI describes it, including its strengths, limitations, and cited sources.",
    },
    sources: {
      title: "Recommendation sources",
      detail: "Which sites should I update first?",
      task: "Show who AI recommends and which pages it cites. Use those citations to suggest where to add information first and what to cover.",
    },
  },
} as const;

i18n.addResourceBundle("zh-CN", "chatMeasurementGuidance", zh, true, true);
i18n.addResourceBundle("en", "chatMeasurementGuidance", en, true, true);

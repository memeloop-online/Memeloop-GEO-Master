import i18n from "../i18n";

const zh = {
  title: "从话题生成问题",
  description: "AI 会预测用户可能会问的问题，保存后可编辑或测量。",
  topic: "话题",
  placeholder: "例如：家庭储能",
  market: "目标市场",
  language: "问题语言",
  projectDefault: "按项目设置",
  submit: "生成问题",
  submitting: "正在发送…",
  retry: "重试",
  error: "发送结果尚未确认，请重试或修改话题。",
  noAccess: "你可以查看已有问题。",
  task: "请根据话题生成并保存一组用户可能会问的问题。\n话题：{{topic}}\n目标市场：{{market}}\n问题语言：{{language}}",
} as const;

const en = {
  title: "Generate questions from a topic",
  description:
    "AI suggests questions people might ask. You can edit or measure them once saved.",
  topic: "Topic",
  placeholder: "For example: home batteries",
  market: "Target market",
  language: "Question language",
  projectDefault: "Use project settings",
  submit: "Generate questions",
  submitting: "Sending…",
  retry: "Retry",
  error: "We couldn’t confirm delivery. Retry or edit the topic.",
  noAccess: "You can view existing questions.",
  task: "Generate and save a set of questions people might ask about this topic.\nTopic: {{topic}}\nTarget market: {{market}}\nQuestion language: {{language}}",
} as const;

i18n.addResourceBundle("zh-CN", "topicQuestions", zh, true, true);
i18n.addResourceBundle("en", "topicQuestions", en, true, true);

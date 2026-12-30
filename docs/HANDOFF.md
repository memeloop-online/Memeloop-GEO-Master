# Memeloop GEO 工程交接

更新时间：2026-12-30。本文提供当前状态、运行入口及必要边界；无需聊天历史即可接手。

## 文档职责

- [product-plan-v1.md](product-plan-v1.md)：产品与验收基线，仅在产品负责人明确变更需求时修改。
- [TODO.md](TODO.md)：未完成工作、当前优先级和验收目标。
- [WORKLOG.md](WORKLOG.md)：完成结果、精确提交、检查与真实运行证据，以及失败定位过程。
- 本文：只维护一份当前检查点、代码导航和运行说明；历史检查点不继续累积。

## 当前检查点

产品版本、[交付里程碑](releases.md)和 [GitHub 进度](https://github.com/memeloop-online/Memeloop-GEO-Master/milestones)按全量交付范围维护。根目录 `pnpm version:check` 核对工作区清单与锁；`pnpm version:set <版本>` 在版本 PR 中统一升版。`1.0.0` 对应完整计划及稳定性验收。

[0.2.0-alpha.14](https://github.com/memeloop-online/Memeloop-GEO-Master/releases/tag/v0.2.0-alpha.14) 已发布。工作台空白对话 → 用样例试一次复测 → 补齐两页并复测。在首屏「改哪一页能多获推荐？」中展开有变化的方案，按问题和平台核对新增或流失、推荐原句、明确名次及引用页。另可选择「更正目录并复测」单独对比价目或点单时间。真实平台验收与模拟回归分别记录，详见[测量对照](measurement-impact.md)。

`0.2.0-alpha.15` 候选：在工作台或测量记录展开回答，点击「按原题复测」，同页对照两次推荐及原文。「查看复测记录」进入这道题的新记录。`RetestQuestion.tsx` 复用测量计划接口，沿用问题修订、模型和账号。验收步骤见[分组复测](measurement-impact.md#分组复测)。

在测量报告中查看跨问题或跨平台反复出现的优点和顾虑，点击「核实这条描述」进入工作台。固定报告的「描述纠错」保存公开资料选段和建议，工作台追问和同题复测都能查看。离线演练支持查看反馈和对照前后原句；项目纠错记录保存在服务端。详见[从描述核实事实](measurement-impact.md#从描述核实事实)。

`0.2.0-alpha.14` 的单条追问沿用 `metadata.measurement_report`。选择「追问这条结论」后，工作台按 `report_id`、`question_target_id` 和 `correction_id` 调用 `report_get`。`saved_assessments` 返回对应的纠错记录、判定与证据；整份报告追问按可见回答分别读取。配套更新 `geo.hostops.v28` 的工作台包、API 和前端。数据库沿用 `0072`。

数据库迁移 `0071_measurement_corrections.sql` 保存项目纠错记录，`0072_correction_assessments.sql` 保存复测判定。先更新 API 再更新 Web。`/api/v1/projects/{id}/measurement-corrections` 提供建议保存与按报告读取；其 `/assess` 子路径按 `report_id`、`retest_report_id` 读取一组判定。POST 增加 `correction_id`、`retest_target_id`，同一条建议和同一份回答复用首次成功结果。验收时选第二个关注对象和一份基线，核对刷新后的对象、时间、依据原句和请求数。

报告按平台、意图和市场展开推荐率，查看提问、推荐原句和前后变化。平台分组同时列出两期的缺测与待解析样本。`useMeasuredQuestions.ts` 读取测量时的问题修订，`impactSegments.ts` 复用同题配对结果，`RecommendationSegments.tsx` 负责报告与演练展示。机会按站点覆盖的问题数、平台数及回答数排序，展开后可选中多页中的具体依据。预测问法、问题集来源及检索词导出见[分组复测](measurement-impact.md#分组复测)。

报告与页面外壳并行加载，空历史按需读取账号。问题集生成、修订、存储和报告共用 `named_entities`，包含点名对象的原文字词与类别。空报告可直接发起测量，站点与页面引用变化分开统计。报告追问支持独立测量与日常问题，冻结评估题留作独立复测。用同名地标、明确比较和待判断的三组问题验证分母；按站点分类核对多份报告、单页操作和对话读回。

主分支从 #223 起，执行器与 API 共同使用 `geo.observation.extract.v8` 提示词、`geo.observation.extract.v10` 解析版本。部署时同步更新两者。临时测量的原问题作为独立上下文传给解析模型，`named_entities` 与本次解析一起保存。`search_queries` 来自搜索工具或片段中的显式数组、关键词块和指明查询路径的增量帧。由模型选定位置、执行器取原词，报告与项目对话工具读取相同的已存解析。验收时分别核对有词、只有搜索状态和多次修订的记录。

无账号体验见[模拟复测与真实验收](measurement-impact.md)。AI 工作台空白对话按需打开 `ExperimentPage`，与独立网页、离线包共用演练界面。`pnpm --dir apps/web lab` 启动独立演练页面及 Mock HTTP 服务，`pnpm --dir apps/web lab:build` 生成离线单文件。修改模拟回答后重启 `lab:serve`。报告和演练共用 `impactMetrics.ts`（同题配对与机会页）、`trackedShare.ts`（竞品对比）和 `citationCoverage.ts`（页面引用变化）。提及字段由 #191 API 同步提供，Web 按已保存的原文和解析结果计算。

报告追问通过 `metadata.measurement_report` 传递证据定位，`recommendation.citation_index` 从保存的推荐项 `citation_urls` 取零基下标。部署时先更新携带最新运行时脚本的 API，再更新 Web。真实模型验收核对当前关注对象、原句、具体引用页和后续改写建议。

搜索对照由 `searchComparison.ts` 使用周期报告的搜索样本和同题推荐证据生成。演练 `lab/search.ts` 单独检索示例页面；离线包、工作台与 Mock 服务共用 `runExperiment`。用例和指标口径见[自然搜索与 AI 引用](measurement-impact.md#自然搜索与-ai-引用)。

当前优先交付测量产品体验与真实浏览器验收；发布开发与真实发布测试暂停。演示环境已按授权初始化新空库并恢复既有 bootstrap 身份，停用原卷保留；旧业务样本仅作历史证据。恢复发布测试前核对既有待执行请求，避免意外重发。

`AgentWorkbenchPage.tsx` 复用 MemeLoop 输入框。首页可直接发送名称，或选择一个测量方向；发送时把用户输入和可见问题用换行分开。计划、引用、报告追问继续使用原有的证据定位。工作台、测量和报告共用持久化结果。交互要求见 [ux-consolidation.md](ux-consolidation.md#首次价值与同页结论)。

PR #179 从真实受理回执记录计划引用，完成回合后在原对话显示持久结果卡片。真实验收确认一次输入、一次发送，原对话显示推荐、排名与引用，刷新后结果仍可读。使用原计划的追问和草稿保留已有合成证据，真实验收待完成。

PR #180 的工具错误恢复已合并。原生循环将业务错误交给模型修正或解释，并在正常完成时保留已受理计划。回合中断后的关联恢复单独跟踪。

PR #181 已合并，同次解析独立提取实体提及、回答态度及可见原文，推荐与排名口径保持独立，契约见 [measurement-answer-mentions.md](measurement-answer-mentions.md)。提示 v6／解析 v8 需要 API、执行器、Web 配套发布；切换前先核对活跃任务与原始结果，部署后再核对真实模型语义。

PR #182 已合并。名称诊断与渠道优先级沿用同一测量记录。`apps/web/src/components/answerSources.ts` 按精确引用关联关注对象及对比对象。首次接入测量账号后返回原问题，受理时清理草稿。发布时重建 `packages/agent-runtime/src/agent-loop.mjs` 所在的对话 bundle 并同步 API 摘要。

PR #183 已合并。在受理事务中关联发起回合与测量计划，对话详情返回 `measurement_receipts`，供中断、取消及正常完成后恢复同一结果。部署顺序为迁移 `0070`、API 与工作进程、Web，按真实回合核对每个计划只出现一次。

PR #184 已合并。结果卡通过 `GET /projects/{project_id}/source-channels` 读取当前项目的渠道目录。网站与路径规则来自领域模块，状态来自可用连接器和项目可用账号。历史回答提供引用及排序依据，目录只更新接入状态。接入状态与实际发布结果分别核对。

追问从测量详情或聊天结果卡进入。整次测量使用 `metadata.measurement_plan_id`，单条引用使用 `metadata.measurement_source` 保存计划、目标、解析版本及原始引用下标。当前回合和历史回合共用 `TurnInput::message_prompt`，模型通过 `measurement_plan_read` 读取对应证据。交付时同步 Web、API 和重新构建的对话 bundle；数据库沿用消息元数据。

聊天首屏验收从空白输入框开始。等回复与自动滚动完成后，核对名次、原文、优先渠道和输入框是否同时可见。聊天卡可展开完整对比与引用；测量详情保留完整视图。两处应分别验收。

问题集保存入口读取助手消息的 `metadata.question_sets`。对话运行时从 `question_create`、`question_revise` 的成功回执取每组在该回合保存的最高修订。查看和测量均携带 `set` 和 `version`；点击时更新当前项目的问题集及对应版本缓存。发布时配套重建对话 bundle、API 及 Web。验收从已看过列表的会话开始，保存第一个版本后再修订，从早先的消息打开原版并核对选题。

| 范围         | 当前已确认状态                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本与升级   | 当前源码版本取根 `package.json`；已发布版本与对应提交见[工作日志](WORKLOG.md)。按相同提交的镜像摘要依次更新执行器、API 和 Web，复核原会话、项目、对话与测量入口。 |
| CI 下载件    | 桌面执行器离线包通过 [Actions 手动构建](remote-login-runtime.md#ci-镜像交付)。Windows V8 归档按锁文件、还原脚本和工作流变更上传，按[本地开发说明](../README.md#windows-v8-ci-artifact)匹配版本。 |
| 最新真实测量 | 原对话发起一次，卡片和刷新均读回保存结果；明确排名及关联引用可见                                                                                          |
| 最新会话清理 | 原对话验收样本的首次删除回执为未知，最终状态待查；此前独立成功清理样本保留                                                                                 |
| 同页结果     | 此前部署页面中英 × 1440／390 四组读回通过；#179 同页信源与聊天卡片的实际页面复验接续，不以合成结果替代                                                   |
| 对话接续     | 此前真实回复已读取精确样本；#179 Markdown 与结果卡片已部署，简洁解读、追问及真实测量完整路径继续验收                                                     |
| 固定报告     | 既有固定快照及历史样本保留；本次同页测量与只读复验未改写原报告                                                                                           |
| PDF 字体子集 | 外部冷／热缓存完整下载已验收，9 页／405,174 字节；性能优化后置                                                                                           |

首次价值计数按路径分别记录：合成完整问题路径为一次输入、一次点击开始，结果留在原页；真实账号选择路径为四次点击、一次输入和一次账号选择，模型发现 8.454 秒、受理 209 毫秒、结果回执约 109 秒。后者是单次样本，不等同于已验证真实最短路径，也不外推多平台稳定性。实际部署只读检查中，讨论入口一次点击进入带精确计划引用的可编辑草稿，未发送对话；不能据此宣称 AI 分析完成。

对话首次发送因 runtime 在读取器挂载前克隆状态，未取得可信分析；该次失败保留。将既有 PostgreSQL 读取器移至持久状态构造后，六项回归及 API／正式应用 Clippy 通过，部署后真实回复已读取精确样本并给出有据建议。此前回答过长、过度解释原始未知回执，Markdown 标题／表格／链接仍为源文本；相关修复已随 #179 部署，实际页面及新回复质量继续验收，不抹去历史失败。

PR #172 将合法原文存档移至提示准备之前，并将来源超限单列为固定诊断。此前提示准备失败的具体异常、来源及清理仍需独立核对，新成功样本不补写旧失败。PR #166 的同会话完成恢复已部署；旧 partial 仍未证明持久恢复或具备删除权限。

PR #175 重复接入修复已完成两轮审查、HTTP／领域／显式 PostgreSQL 回归、完整检查及部署；迁移 0069 与目的字段约束通过，迁移后的旧二进制不能继续完成登录。已有账号占用保留至关闭确认，关闭失败后使用持久目的账号重试。实际重新登录保存与另一平台身份冲突继续独立核验，模型发现成功不替代测量成功。

任意话题测量无需企业资料、优化周期或关注对象。首页对话与详情继续共用持久问题集和关注对象；品牌、直接品牌排名及旗下产品分别统计，契约见 [recommendation-measurement.md](recommendation-measurement.md)。产品／店铺名称经必要追问形成完整诊断、有引用依据的渠道优先级及多平台稳定性仍未完成，不能用一次同页结果替代。

接续顺序：先从名称进入测量，核对账号接入返回原题、测量完成、来源建议与同计划追问。分别验收中断回合受理回执、固定报告单条追问和多平台清理。候选静态资源、合成浏览器、部署和真实语义证据分别记录。精确历史证据见 [WORKLOG.md](WORKLOG.md)，剩余范围见 [TODO.md](TODO.md)。

## 产品与实现边界

默认入口为 AI 对话，立即显示输入框，首次发送时才创建会话。专业页面查看和微调同一持久数据；任意话题测量不依赖企业资料或优化周期。导航合并要求见 [ux-consolidation.md](ux-consolidation.md)。

产品主线为：版本化企业资料 → 冻结文档清单的第一层 fan-out → 文档 × 平台的第二层 fan-out → 发布与独立测量证据 reduce → 不可变周报和下一轮增量。MemeLoop 组织循环与工作流；Rust 负责权限、状态、预算、幂等、持久记录及外部副作用。

当前实现包含同源 Cookie／CSRF 身份底座、资料导入与版本、内容生成／修订、分发清单／outbox、账号与网络资源、独立测量及报告。TXT／Markdown／CSV、异步 PDF 与 Office 各有独立导入契约。真实发布、无人值守跨周期、生产费用／容量等仍按 TODO 验收，不能由工具注册或一次样本推定完成。

当前正文使用 schema 2。Agent 旧知识 search／ask 注册及启动依赖已移除，资料导入、编辑、存档和显式来源版本读取保留。生成、检查和修正提示均已迁入既有 MJS 工作流，通过 PR #82／#84 合并并包含在部署镜像中；双文档真实生成、检查及导出通过，自动修正继续独立验收。供应商协议适配归 MJS，答案、引用和推荐由 AI 提取；Rust 保存通用来源、状态与审计。

## 代码入口

Rust 的 API、领域及持久化业务均按 `accounts`、`agent`、`content`、`knowledge`、`measurement`、`partners`、`projects`、`publishing` 归类；从各目录的 `mod.rs` 进入，旧的根级业务文件路径已失效。

| 关注点              | 入口                                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 应用装配／模型路由  | [app/src/main.rs](../crates/app/src/main.rs)、[api/src/lib.rs](../crates/api/src/lib.rs)、[runtime-deployment.md](runtime-deployment.md)                                                                                   |
| AI 会话与执行       | [AgentWorkbenchPage.tsx](../apps/web/src/pages/AgentWorkbenchPage.tsx)、[api/src/agent/mod.rs](../crates/api/src/agent/mod.rs)、[run_executor.rs](../crates/api/src/agent/run_executor.rs)                                 |
| JS 工具／内容工作流 | [agent-loop.mjs](../packages/agent-runtime/src/agent-loop.mjs)、[content-workflow.mjs](../packages/agent-runtime/src/content-workflow.mjs)、[worker/src/host.rs](../crates/worker/src/host.rs)                             |
| 问题集／测量／报告  | [QuestionSetsPage.tsx](../apps/web/src/pages/QuestionSetsPage.tsx)、[api/src/measurement/mod.rs](../crates/api/src/measurement/mod.rs)、[persistence/src/measurement/mod.rs](../crates/persistence/src/measurement/mod.rs) |
| 账号／远程登录      | [api/src/accounts/mod.rs](../crates/api/src/accounts/mod.rs)、[browser-runner/src/server.mjs](../packages/browser-runner/src/server.mjs)、[remote-login-runtime.md](remote-login-runtime.md)                               |
| 内容／发布          | [api/src/content/mod.rs](../crates/api/src/content/mod.rs)、[api/src/publishing/mod.rs](../crates/api/src/publishing/mod.rs)、[ContentPages.tsx](../apps/web/src/pages/ContentPages.tsx)                                   |

## 本地运行

先查看 `git status --short` 与最近提交，保留已有工作树和并发改动。源码、构建缓存、临时目录及测试产物使用指定工作卷；Windows V8 预编译库恢复及校验见 [README](../README.md#windows-v8-ci-artifact)，无需重新编译 V8。

环境要求：Node.js 22.17+、pnpm 10.17.1、Rust 1.96+；持久依赖可用 Docker Compose。内存模式适合 UI／API 开发，重启即丢失数据：

```powershell
pnpm install --frozen-lockfile
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
$env:GEO_DEV_PASSWORD = "choose-a-local-password"
cargo run -p geo-app
```

另开终端执行 `pnpm --dir apps/web dev --host 127.0.0.1`，访问 `http://127.0.0.1:5173`，使用合成开发账号 `demo@localhost` 和上述开发密码。Vite 将同源 API 请求转发至回环后端。

持久模式先按 [.env.example](../.env.example) 启动专用 PostgreSQL，并在进程环境设置 `DATABASE_URL`；复制 env 文件不会自动载入 Rust 进程。启动自动迁移，连接／迁移失败直接终止，不回退内存。迁移不创建用户、Host 或成员关系，需按 [runtime-deployment.md](runtime-deployment.md) 显式 `--bootstrap`。

复用持久本地环境的监督启动、真实浏览器软件登录检查及交互窗口见 [local-workspace.md](local-workspace.md)；私有配置保存在仓库外。持久模式使用 Secure Cookie，浏览器须走配置正确的 HTTPS 入口。

### 模型与 bundle

执行 `pnpm agent:bundle` 生成 `packages/agent-runtime/dist/` 下的对话和内容两份 bundle，产物不提交；重建后重新计算实际文件 SHA-256 并更新配置。

本地对话单回合须同时设置 `GEO_AI_BASE_URL`、`GEO_AI_API_KEY`、`GEO_AI_MODEL`、`GEO_AGENT_BUNDLE_PATH`、`GEO_AGENT_BUNDLE_SHA256`。默认只允许回环内存模式；持久本地开发的固定作用域开关、正式租户 Token Center 路由及两者限制见 [runtime-deployment.md](runtime-deployment.md) 和 [token-center-integration.md](token-center-integration.md)。

内容工作流另配置 `GEO_CONTENT_BUNDLE_PATH`／`GEO_CONTENT_BUNDLE_SHA256`。部分配置、摘要错误或超过 8 MiB 的 bundle 会被拒绝；无模型能力如实返回 `capability_missing`。已封存内容可在无模型时恢复分发准备，不能据此推定可以生成新正文。

## Runtime 必须保留的约束

- V8 isolate 在同一个 `spawn_blocking` 任务内创建、驱动、销毁，并使用自己的 current-thread Tokio runtime；host 能力调用投回应用 runtime，避免非 Send V8 状态跨线程以及 I/O 资源跨 runtime。
- JS 只加载批准的内存模块并调用封闭 host ops，不持有凭据或任意文件／网络／进程权限。以 `HOST_OPS_VERSION` 和 `HostOp::COUNT` 为当前契约依据；跨包变更须同步 bundle、实际摘要及调用方。
- 每回合默认 64 MiB V8 堆上限、near-heap 终止、墙钟截止与 Rust 输出预算；取消触达 isolate 及挂起的模型调用，新回合不复用旧取消状态。生产多副本和资源容量仍需独立验收。
- HTTP 提交只表示受理；持久原子领取才开始执行。queued 扫描、内容执行租约与 Agent running 恢复是不同机制。
- `GEO_SINGLE_PROCESS_EXECUTOR` 默认关闭；仅整个数据库严格单执行进程才可启用旧 running 启动对账，滚动部署／多副本不得启用。running 多副本租约、优雅关闭和中途 checkpoint 仍未完成。
- tool-call ledger 的 intent／attempt／outcome 和完成结果存档不等于中途恢复；未知外部结果须查回，不盲目重发。详见 [agent-tool-ledger.md](agent-tool-ledger.md)。
- 缺测不算未提及，发布未知不算失败；清理权限独立于答案解析成功。恢复不改写原始来源，不给历史证据补造归属、完整性或删除权限。

## 部署与秘密

容器、镜像与清单入口见 [cluster-demo.md](cluster-demo.md)。先核对不可变镜像摘要、迁移和跨组件契约，再选择升级顺序：

- 升级前停止新受理／派发，核对活跃任务、登录引用、浏览器占用及未知回执，保留数据库、凭据与正在使用的会话；执行器就绪后再恢复派发。就绪状态不能代替业务验证。
- 增加执行器回传字段时先部署能接受该字段的 API，再切换执行器；远程登录 `desktop-readiness` 则先执行器后 API，回滚反向。通用回执及 host DTO／op 的跨包变更按对应 PR 配套发布。
- 持久登录支持空到期时间；旧 API 不能读取新会话，不可混用不兼容实例或直接回滚旧二进制。回滚需兼容读取或显式会话处理。
- API／runner 通过 `GEO_BROWSER_RUNNER_URL`／`GEO_BROWSER_RUNNER_TOKEN` 连接；64 位十六进制 `GEO_CHANNEL_SECRET_KEY` 必须跨重启保留，否则已有加密登录态不可恢复。资源管理员池作用域由 `GEO_OPERATOR_POOL_TENANT_ID` 配置。
- 远程登录使用维护中的 noVNC／VNC 桌面栈；不恢复截图轮询、坐标／按键接口或自制输入、剪贴板协议。成熟桌面输入法、断线及中文输入仍需实际验证。
- 模型传输诊断使用 `RUST_LOG=geo_api=info,geo_provider=info`，只记录固定阶段、状态、耗时、请求大小及有限错误分类；模型列表可达不证明推理成功。
- 真实地址、研究对象、客户／供应商身份、账号、凭据、私有截图及运行上下文不写入 tracked 文件、日志、测试夹具、提交或 PR。秘密仅由服务端环境／秘密管理器注入，禁止放入 `VITE_*`、JS、消息或 checkpoint。
- PostgreSQL FORCE RLS、非 bypass 角色、正式对象存储、权益／结算及容量目标仍以 TODO 验收；Compose 中存在 NATS／Redis／MinIO 不代表产品已接入。

## 验证与交付

按变更范围运行定向回归；完整基线命令为：

```powershell
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets
```

PostgreSQL 回归使用可丢弃空库，在环境设置 `GEO_TEST_DATABASE_URL` 后执行 `cargo test -p geo-persistence --test postgres -- --ignored`；测试会迁移并写数据，禁止指向共享或重要数据库。忽略测试必须显式运行，不把默认跳过当作通过。

生成 bundle 的无真实凭据装配验证：`cargo test -p geo-app generated_bundle_runs_one_turn_through_assembled_provider -- --ignored`。它使用测试 transport，不代表真实模型或渠道成功。

浏览器烟测入口为 `scripts/verify-web-smoke.mjs`：先编译本提交应用并设置 `GEO_SMOKE_APP_BINARY`，截图目录 `GEO_SMOKE_OUTPUT_DIR` 放仓库外。它使用真实 Rust API／Vite 和已有 Chromium，不下载浏览器；端口、临时目录及浏览器缓存可配置。内容模式 `GEO_SMOKE_CONTENT=1` 需先生成两份 bundle 及可用 Python 标准库，使用合成模型夹具，不继承工作站凭据。默认端口 8080／5173，夹具端口 18081，须避开已有服务。

烟测只清理自身启动的服务。可用 `GEO_SMOKE_API_PORT`／`GEO_SMOKE_WEB_PORT`／`GEO_SMOKE_PROVIDER_PORT` 指定端口，`GEO_SMOKE_TMP_DIR`、`PLAYWRIGHT_BROWSERS_PATH` 和 `GEO_SMOKE_PYTHON` 指定临时目录、已有浏览器及 Python。验收同时检查窄屏根节点溢出与内部裁切；合成流程不证明真实模型质量、发布、搜索或生产持久部署。

每个增量通过短 PR 交付至 main，最多两轮协调审查与指定 Kimi 审查，验证检查后 squash merge，标题保留 PR 编号；替代审查人须经产品负责人批准。跨包 API／工具／schema 改动列明适配要求。提交前检查 staged 内容与文件名是否含私有上下文；删除合并分支前核对无未合并工作并保留活跃工作树。

## 主题文档索引

- 测量与排名：[standalone-measurement.md](standalone-measurement.md)、[question-sets.md](question-sets.md)、[recommendation-measurement.md](recommendation-measurement.md)、[measurement-weekly-reports.md](measurement-weekly-reports.md)。
- 原文恢复与清理：[saved-observation-analysis.md](saved-observation-analysis.md)、[observation-completion-recovery.md](observation-completion-recovery.md)、[provider-conversation-lifecycle.md](provider-conversation-lifecycle.md)。
- 账号与网络：[operator-account-onboarding.md](operator-account-onboarding.md)、[operator-login-queue.md](operator-login-queue.md)、[account-network-bindings.md](account-network-bindings.md)、[durable-browser-ownership.md](durable-browser-ownership.md)、[browser-disposal-receipts.md](browser-disposal-receipts.md)。
- 资料导入：[w03-knowledge-contract.md](w03-knowledge-contract.md)、[csv-import.md](csv-import.md)、[pdf-import.md](pdf-import.md)、[office-import.md](office-import.md)、[p00-attachment-import-slice.md](p00-attachment-import-slice.md)。
- 内容与分发：[content-auto-repair.md](content-auto-repair.md)、[content-reuse.md](content-reuse.md)、[content-media-contract.md](content-media-contract.md)、[publication-reconciliation.md](publication-reconciliation.md)、[rich-publication-delivery.md](rich-publication-delivery.md)。
- 模型、报告与接入：[project-ai-settings.md](project-ai-settings.md)、[scoped-test-ai.md](scoped-test-ai.md)、[measurement-period-and-search.md](measurement-period-and-search.md)、[report-preview.md](report-preview.md)、[seo-geo-delivery.md](seo-geo-delivery.md)、[partner-integration.md](partner-integration.md)。

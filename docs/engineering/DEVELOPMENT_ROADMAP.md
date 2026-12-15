# 开发路线图

本文件是工程路线图。产品侧的 1.0 模块和阶段大纲在 [PRD_1.0_AND_ROADMAP.md](../product/PRD_1.0_AND_ROADMAP.md)。两边不重复同一份长计划。产品文档写用户要看到什么。本文件写每阶段的任务、前提、验收、失败条件和交付物。

**【1.0 要求】** 阶段按依赖排列。没有前一阶段的验收记录，后一阶段缺少前提。下面的任务是要求，不是完成记录。

**【已确认决策】【CONFIRMED】** `471f0a6d6f047afcb643115ae1c0a836579d4875` 不是可靠工程基线。2026-12-04 `git fetch origin main` 之后，默认分支仍停在这个提交。阶段 0 不能因此算通过。

未完成项、暂时接受的问题和仍待调查的线索，以 [ENGINEERING_STATUS_2026-12-04.md](ENGINEERING_STATUS_2026-12-04.md) 为准。未决的数据问题以 [OPEN_QUESTIONS.md](../product/OPEN_QUESTIONS.md) 为准。本路线图不替那些问题选答案。

核心执行环仍是主线：用户说出长期目标，Core Agent 理解并规划，做权限判断并调度，Runtime 和工具实际执行，收集证据并客观验收，然后更新记忆、持续跟进并报告。模型说做完了，不足以把任务当成做完。

### 阶段 0：建立可信的工程基线

**【1.0 要求】** 任务：

- 选定一个提交作为以后对比的工程基线，并写明它的测试分类。
- 把已经记录的全量失败、`test:site` 结果、Guest 等待、例行状态和验收回写，按「已分类 / 仍待调查」分开。
- 保持只读，直到分类结果允许修改代码。

前提：有一份可复查的默认分支提交。2026-12-04 这份提交是 `471f0a6d`，但它本身还不是基线。

验收：有一份书面基线说明，指出提交、测试命令、通过与失败的分类，以及仍未解释的条目。`pnpm test:site` 的通过不能被写进这份说明来代替 Runtime 端到端闭环。

失败条件：把 `471f0a6d` 或任何尚未分类测试的提交写成可靠基线。把模型、PR 正文或单组测试的自述写成全库测试已经通过。

交付物：基线说明，以及仍开放条目的证据（命令、提交、时间、原始结果）。本档案不是那份基线说明。

### 阶段 1：打开一条真实的单任务执行环

**【1.0 要求】** 任务：用一条任务走完「派发、Runtime 实际执行、证据回写、按证据判断」。判断依据不是模型的完成句。

前提：阶段 0 的基线说明存在，并且这条环要用到的测试可以在隔离环境里重跑。

验收：证据里能看到实际执行留下的内容、命令结果或用户确认，并且验收结论与这些材料一致。只有工具次数或路径时，结构化条件保持不可下结论。

失败条件：进程退出或工具 `ok` 被写成验收通过。调度进程编造文件正文或命令输出。

交付物：一次可复查的单任务记录，包含派发 id、条件 revision、证据和验收计算。

#### 2026-12-13 基线分类与单任务实施记录

本次对照提交是 `b1d111fb9b3a1f9d62c8d77a608a5b9510e50d2a`，环境为 Node `24.24.0`、pnpm `10.33.0`。修改前的核心 28 项测试全部通过；这只能作为本次增量修改的对照，不能把整个默认分支写成全库可靠基线。

已分类的工程结果：

- 修改后 `pnpm test:site` 为 204 项，203 通过、1 项因 PostgreSQL 不可达而跳过；相关 Runtime 生命周期测试 130 项通过；`pnpm lint` 和 `pnpm test:packaged-server` 通过。
- `pnpm broker:test` 为 102 项，101 通过、1 个既有安装令牌哈希断言失败；失败文件不在本次修改范围。
- `pnpm test:electron` 同时存在既有文案、路径顺序断言失败，以及缺少 X Server 导致的图形进程启动失败；失败文件不在本次修改范围。
- 全量 Vitest 基线运行十余分钟后没有最终汇总且无 CPU 进展，已停止并保留为未完成项。完整 `typecheck` 在 2.5GB 堆限制下仍内存耗尽；这不是类型正确的证明，但服务端发布构建和打包冒烟已通过。
- Guest 等待和 Nightly 失败后状态的旧线索没有在本次复现，仍不能用这份记录关闭。

阶段 1 的隔离记录在 `commercial/orchestration.test.mjs` 的 `stage 1 persists a real command result, accepts its revision, and only then writes memory` 测试中，可用 `node --test --test-name-pattern='stage 1' commercial/orchestration.test.mjs` 重跑。一次实际运行的样本为：dispatch id `3fbdae08-6df4-48c5-821f-fe247e2caf2c`，Runtime assignment id `5bc42ddd-f221-4f6c-a35f-61d4c2a75c2f`，criteria revision `1`。工具宿主实际启动 Node 子进程，保存的结果为退出码 `0`、stdout `stage-1-command-ok`；关闭并重开 Runtime store 后结果仍存在。`evaluateAcceptance` 计算为 `completed`，随后才写入项目级 verified 记忆，样本 memory id 为 `aef7944a-29d8-4d67-8cdf-1d3d6a05d0b4`。

本次只把带结构化条件的任务改为必须凭已绑定 dispatch 的客观结果完成，并补齐异步查询、恢复后的记忆写入。没有结构化条件的旧次数路径仍保留，状态语义没有完全统一；阶段 2 到阶段 7 不能因此记为完成。

### 阶段 2：统一任务、Runtime、进程和验收状态的语义

**【1.0 要求】** 任务：写明任务状态、Runtime 状态、进程退出、证据是否存在、验收 `outcome` 各自表示什么，并让持久化状态与这些定义一致。

前提：阶段 1 至少有一条真实记录可以用来对照这些词。

验收：同一次执行在任务行、派发行和 Runtime 行上的状态能够按书面语义解释。`no_criteria`、`completed`、`running` 不会互相替代。

失败条件：次数完成路径和结构化验收路径用同一个「完成」字样表达两种含义，却没有书面区分。进程失败后持久化状态仍无解释地保持 running。

交付物：一份语义对照，以及一组对照该语义的检查。导出和备份是否纳入 `criteria` 与观察，要在这份对照里做出有兼容说明的决定；在决定之前保持未决，不能悄悄丢字段，也不能悄悄改旧客户端。

#### 2026-12-13 状态语义实施记录

本次对照分支是 `feat/stage2-status-semantics`，基于阶段 1 的 PR #74（head `3166f0905b64d23445afdd7f0b018410847a816d`），环境为 Node `24.24.0`、pnpm `10.33.0`。

语义对照已落成代码，在 `commercial/task-state.mjs`，任务视图经 `stateSemantics` 字段同机携带四组互相不替代的含义：

- 任务生命周期（`task.status`）：`ready` 可派发、`running` 已派发没有可核验终态、`verifying` 执行到终态但验收未完成、`waiting_approval` 等人确认、`completed` 只表示生命周期关闭、`failed`、`cancelled` 等。「任务 completed」不等于「客观验收通过」。
- Runtime assignment（`runtime.status`）：`queued`／`running`／`needs_input`／`completed`／`failed` 等。「Runtime completed」只表示执行到终态，不等于验收通过。
- 验收结果（`acceptance.outcome`）：`completed` 表示当前 revision 的结构化条件全部由对齐证据通过；`no_criteria` 表示没有可计算条件，不能表示客观验收；`incomplete`／`partially_completed`／`needs_review`／`criteria_changed` 各表示证据不足、部分通过、待人复核、证据绑在旧 revision。
- 完成依据（`completion.basis`）：`none` 未关闭；`structured_acceptance` 由当前条件结构化验收关闭，只有它 `verified` 为真；`legacy_execution_counts` 是无结构化条件的旧路径，只说明观察到执行证据并关闭任务，不说明客观验收；`user_marked_completed` 是用户动作关闭；`unverified_completion` 是现有记录无法解释的关闭。

旧次数路径的行为变化：`commercial/orchestration.mjs` 中无结构化条件且观察到执行证据的任务仍然关闭生命周期（`performed=true`、`status=completed`、`sideEffect=done`、可走下一步），但 `dispatch.verified` 与 `execution.verified` 一律为 `false`，不再写入 verified 记忆；恢复路径同样只能把这种记录恢复为 `legacy_execution_counts`，不能恢复成 verified。进程失败仍映射为任务 `failed`，不保持 running。

导出与备份决定（含兼容说明）：`commercial/core-export.mjs` 维持 `schemaVersion: 2` 不变，只做追加，旧客户端可忽略新字段。任务的条件 `criteria` 与 `criteriaWatermark`、计算的 `acceptance`、`stateSemantics`，派发的 `criteriaSnapshot` 与清洗后的 `evidence` 纳入导出；命令证据只导出已清洗的 `command`／`exitCode`／`stdout`（凭证形状命令整条去掉，stdout 里的授权头、私钥、口令赋值打码）；桌面观察只导出服务器已规范化的工具行与相对路径；模型文本、事件正文、凭证不导出。完整本地备份仍保留服务器中的原始结构化记录。任务条件被清空后，视图和导出都不携带 `criteriaWatermark`，revision 烧毁下限只留在存储行内由 `applyCriteria` 执行。该策略以导出包的 `evidencePolicy` 字段书面固定。

对照语义的检查：

- `node --test commercial/task-state.test.mjs commercial/orchestration.test.mjs commercial/task-acceptance.test.mjs commercial/core-export.test.mjs commercial/task-criteria.test.mjs commercial/core-agent.test.mjs`：26 项全部通过，覆盖四组含义互相不替代、无条件旧路径标为 `legacy_execution_counts` 且 `verified=false`、手动完成与无法解释完成不算验收、导出携带新字段且凭证形状内容不泄漏。
- `node --test --test-name-pattern='stage 1' commercial/orchestration.test.mjs`：阶段 1 真实命令样本回归通过，`completion.basis` 为 `structured_acceptance`。
- `npx vitest run server/core-dispatch.test.ts server/runtime/store.test.ts server/desktop-runtime-turns.test.ts server/runtime/runtime.test.ts server/runtime/scenarios.test.ts`：5 个文件 130 项全部通过；其中桌面次数路径断言已按新语义改为任务关闭、`verified=false`、依据 `legacy_execution_counts`。

本次只统一状态语义并固定导出策略；阶段 3 到阶段 7 不能因此记为完成。全量 Vitest 基线、完整 typecheck、`broker:test` 既有失败、Electron 既有失败与旧线索的状态同阶段 1 记录，本次未改变。

### 阶段 3：Core Agent 的目标理解与规划

**【1.0 要求】** 任务：用户给出长期目标后，Core Agent 形成可查看的计划和任务拆分。拆分规则在 [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) 有答案之前，用显式、可撤销的计划，不把自动拆分写成不可更改的事实。

前提：阶段 2 的状态语义已经写明，否则计划里的任务状态无法解释。

验收：计划来自该目标，用户能看见计划，用户能拒绝或修改。模型文本不能直接把目标标完成。

失败条件：计划只存在于聊天句子里，存储中没有对应目标。拆分把未决的 Goal 与 Thread 关系写成了唯一方案。

交付物：一条从用户原话到可存储计划的记录，以及用户修改计划的记录。

#### 2026-12-13 显式目标计划实施记录

本次对照分支是 `feat/stage3-goal-plans`，基于阶段 2 的 PR #75（head `118878081269c0ea17397496772126c4d01f6ff9`），环境为 Node `24.24.0`、pnpm `10.33.0`。PR #74 与 PR #75 均未合并，本分支没有修改 `main`。

动手前在 GitHub 检索了 agent task plan DAG、undo/redo command pattern、TypeScript 以及 human-in-the-loop agent plan approval 等复用方向。结果没有能直接兼容 LQT 现有账户隔离、goal 校验、验收语义和 pay 快照的组件，因此没有引入外部框架；本次复用的是仓库自己的 `postGoal` 与 `readGoalInput` 路径，不建立第二套目标创建逻辑。

实现范围：

- `commercial/core-plan.mjs` 新增账户隔离的 `corePlans` 对象和 API。`sourceText` 保存用户原话，`proposal` 保存经过现有 goal 输入校验的解析计划；计划先于 goal 存在，创建 draft 不会创建 goal、Core Agent 或执行任务。
- draft 可以通过账户隔离的 API 列表和单项视图查看，可以编辑或拒绝。每次编辑递增 `revision`，`history` 记录 create/edit/accept/reject/revoke，edit 项保留修改前的 proposal；rejected 计划不能再编辑或接受。
- 接受 draft 复用现有 `postGoal`，只物化一个 active goal，任务仍为 ready，结构化任务条件的 revision 与未验收状态保持原义。重复接受返回冲突，不会重复建 goal。模型回复形状仍由 `routeCoreAgent` 统一拒绝，不能代替用户创建、编辑或接受计划，也不能把目标标完成。
- accepted 计划仅在目标的任何任务都没有 dispatch 触及时可以撤销；撤销归档 goal，不删除执行证据。已有 dispatch 时返回冲突，goal 保持 active，不能把已执行工作撤销掉。
- `corePlans` 注册进现有 `TABLES`，随 pay 快照保存和恢复；账户删除沿用现有保留流程。计划不接触真实用户应用或数据，测试全部使用内存表、隔离账户和临时目录。
- Goal、Project、Task、Thread 的划分、自动拆分粒度、用户确认层级和 Thread 上下文共享仍按 `OPEN_QUESTIONS.md` 保持未决，本次没有替这些问题选定唯一模型。

检查记录：

- `node --test commercial/core-plan.test.mjs`：3 项全部通过，覆盖原话到 draft、查看与账户隔离、修改历史、拒绝、接受只建一个 goal、模型文本拒绝、执行后的撤销防护和快照往返。
- 阶段 1／2 聚焦回归：26 项全部通过；Runtime 的 5 个 Vitest 文件共 130 项全部通过。
- `pnpm test:site`：208 项中 205 通过、2 失败、1 项因 PostgreSQL 不可达而跳过。两个失败分别是 `commercial/acceptance-1.0.test.mjs` 的 scenario A 第 263 行和 scenario B 第 499 行，均为期望 `verified=true`、实际为 `false`。在未包含本次改动的阶段 2 head `1188780` 隔离 worktree 中重跑同一文件，得到相同两项失败，因此记录为阶段 2 基线既有失败，不归因于本次计划改动，也不写成全站测试通过。
- `core-plan.test.mjs` 已加入 `package.json` 的 `test:site`，后续固定入口会包含这三项计划测试。
- `pnpm lint`：0 warnings、0 errors。

明确未做项：本次没有自动模型规划器，调用方需要同时提交用户原话和解析后的 proposal；没有图形界面的计划看板，当前“可查看”是账户隔离的 API 计划视图；`core-export` 暂未导出 plans，导出结构与兼容策略需另行决定，不在本次悄悄扩展；没有实现阶段 4—7 的长期记忆、授权内自主决定、持续跟进或 1.0 产品验收。本记录只证明显式计划对象及用户动作流和上述局部检查，不把阶段 3 写成完整产品链已经验收。

### 阶段 4：长期记忆与连续身份

**【1.0 要求】** 任务：把用户级记忆接到持续身份上。纠正、过期、冲突和导出按记忆文档里的 1.0 要求工作。Bot 文件记忆是否并入，仍要单独决定。

前提：阶段 3 的目标是可存储对象，记忆才知道自己挂在哪个目标上。

验收：同一 Core Agent 在新的对话里使用的是纠正后的记忆。任务结束不会删除该目标的记忆。密钥不会被写入记忆。

失败条件：把聊天日志数据库当成长期记忆已经完成。把次数型「已核对」句子写成能力记忆或客观验收。

交付物：记忆种类对照表，标明哪些已在代码里、哪些仍是研究项，以及一组纠正和过期的检查记录。

#### 2026-12-13 长期记忆接入新对话实施记录

本次对照分支是 `feat/stage4-memory-continuity`，基于阶段 3 最终树 `55c79aac48bb46c91c0a4e9732faa8f49ad8312f`，环境为 Node `24.24.0`、pnpm `10.33.0`。PR #74、#75、#76 均未合并，本分支没有修改 `main`。

动手前扩大了 GitHub 复用检索，查看了 TypeScript agent memory 项目以及 DeepChat 的记忆类型和更新测试。外部项目包含向量检索、嵌入式存储、生命周期和派生关系等更大架构，不能直接套进 LQT 的账户隔离、goal 范围和 pay 快照；本次没有引入新记忆框架。实际复用的是仓库已有的 `memoryContext`、`memories` 路由和 hosted converse 记忆格式，只把已有格式函数抽出复用。

实现范围：

- 普通 `POST /api/chat` 原来只发送当前 Thread 的消息。现在调用现有 `memoryContext`，把该账户当前可用的用户级记忆临时拼入最新用户消息，再发送给现有 lk666 路由。记忆不作为新的指令，不写入 `conversations` 的用户／助手消息记录，不改变计费、模型路由或 Core Agent 创建逻辑。
- 普通新对话使用空 goal 范围，因此项目记忆仍只由带明确 goalId 的任务型 hosted converse 召回。本次没有决定不同 Thread 是否共享同一目标上下文，也没有给聊天 API 新增 goal 绑定。
- 新对话继续使用账户已有的 Core Agent，不因 conversationId 改变而创建第二个身份。纠正后的内容进入后续模型请求，旧文本只留在 invalid 历史；过期、直接否定冲突中被 blocked、已停用、其他 goal 项目范围和其他账户的记忆不进入该请求。密钥形态内容仍由现有路由拒绝。
- 目标任务完成后，项目 progress 记忆继续挂在原 goal；完成 goal 的用户动作不删除该记忆。没有把聊天日志当成长期记忆，也没有把次数型「已核对」改称能力记忆或结构化验收。
- [MEMORY_AND_CONTINUITY.md](../product/MEMORY_AND_CONTINUITY.md) 新增记忆种类对照表，区分代码已实现、只有能力目录和仍属研究项的内容；同时按当前 `core-export.mjs` 更正了 schemaVersion 2 已携带 criteria 和清洗后桌面观察的旧文档描述。Bot Markdown 记忆与商业层记忆仍未合并。

隔离检查记录：

- `node --test commercial/memory.test.mjs commercial/hosted-converse.test.mjs commercial/pay/server.test.mjs`：51 项全部通过。新对话验收使用两个不同 conversationId、一次新登录 token、同一 coreAgentId 和 mock fetch；第一次请求含旧推断，纠正后第二次请求只含新内容，不含旧文本、过期、冲突、停用、项目级、其他账户和密钥测试文本。读取第二次对话存档只有用户原话与助手回复，没有注入的记忆。
- 目标完成保留检查使用独立内存表：由 completed 任务和 verified runtime dispatch 形成项目记忆后，执行 goal complete，记忆仍存在，并只在原 goal 的 `memoryContext` 中可用。该检查与既有真实命令验收测试分别证明各自环节，不合并写成完整产品验收。
- Core Agent／计划／验收／导出／Runtime 接入／记忆等聚焦回归：38 项全部通过。既定 Runtime 生命周期 5 个 Vitest 文件共 130 项全部通过。
- 复核 `commercial/acceptance-1.0.test.mjs` 的两个既有失败后，确认它们仍要求无结构化条件的 spend 次数路径返回 `verified=true` 并写入 verified 项目记忆，与阶段 2 已实现的语义冲突。本次复用 `commercial/orchestration.test.mjs` 的既有断言，只把这两个场景对齐为 `acceptance.outcome=no_criteria`、`completion.basis=legacy_execution_counts`、`verified=false`，并明确该路径不写 verified 项目记忆；没有修改生产代码或放宽结构化验收。验收、编排、状态语义、导出和记忆聚焦回归共 25 项全部通过。
- 最新 `pnpm test:site`：210 项中 209 通过、0 失败、1 项因 PostgreSQL 不可达跳过。这表示固定站点测试入口当前无失败，不等于真实 Runtime、桌面／云联动或 1.0 产品场景已经客观验收。
- `pnpm lint`：0 warnings、0 errors。

明确未做项：没有合并 Bot 文件记忆，没有回答无日期信息变旧、失败经验粒度或 Thread 目标上下文共享问题，没有实现能力与工具长期记忆类型，也没有实现阶段 5—7。这里证明的是普通 hosted 新对话的限定召回链路和上述局部检查，不等于所有 Thread、Runtime 和真实产品场景已经客观验收。

### 阶段 5：授权内的自主决定

**【1.0 要求】** 任务：在已经授予的范围内，Core Agent 可以选择下一步。范围外、高风险和被撤销的动作停下来。

前提：阶段 2 的状态能表达等待批准，阶段 4 的记忆不会在自主步骤里被当成扩大权限的理由。

验收：授权内的一步可以调度并留下审计。未点头的花钱、对外发送和删除不执行。撤销后的重放不执行。

失败条件：长期运行之后权限变宽。完全访问被当成三类高风险动作的点头。

交付物：一组允许、拒绝、撤销的审计样本。样本不含密钥和对话正文。

#### 2026-12-13 授权内自主决定实施记录

本次对照分支是 `feat/stage5-autonomous-decisions`，基于阶段 4 的 PR #77（head `82a52e5c2fa911e424544673f238a30413a85827`），环境为 Node `24.24.0`、pnpm `10.33.0`。PR #74、#75、#76、#77 均未合并，本分支没有修改 `main`。

动手前在 GitHub 检索了 agent 授权策略引擎与 human-in-the-loop 审批组件两个方向。检索结果多为小规模概念验证项目、其他语言实现，或会整体替换 LQT 现有 `authorization.mjs`／`nod.mjs`／审批模式模型的框架，按复用约定评估许可证与适配性后均未引入。本次复用仓库已有的 `evaluatePolicy`、`decideNod`、`matchingGrant`、`grantRevoked`、`writeAudit`、`runDispatch` 与运行时 `tightenHandoff`，只新增自主决定这一层。

实现范围：

- `POST /api/core-agent/goals/:goalId/decide`：Core Agent 在一个 active 或 paused 目标上自主选下一步。它只从该任务 scope 上仍然有效的授权中选择能力与动作（同 scope 最新一条 live grant），没有授权、授权过期、能力不可用或离线时停下；任务保持 ready，不产生派发，也不建审批 hold。
- 授权内的一步经 `evaluatePolicy` 校验后复用 `runDispatch` 派发，审批级别经 `tightenHandoff` 收紧、从不放宽；决定与派发共用同一 correlationId。一次 decide 只推进一步，`follow` 关闭。
- 花钱、对外发送和删除三类高风险动作，即使授权 decisionMode 为 full 也停下等人点头：不执行、不改任务状态、不产生派发；审计 decision 为 `needs_approval` 并按既有规则产生邮件通知。完全访问不被当成这三类动作的点头。
- 撤销后的重放不执行：没有更新的 live grant 时，revoked grant 使 decide 返回 403，审计 decision 为 `revoked`；重新授权后才可再次决定并派发。过期授权按「还没有授权」停下。模型回复形状不能替 Core Agent 做决定，decide 与 dispatch 一样拒绝模型请求体。
- 每个决定写一条 actorRef 为 `core-agent:<agentId>` 的审计行，decision 为 `allowed`／`needs_approval`／`blocked`／`refused`／`revoked`。`GET /api/core-agent/decisions` 返回该账户的允许、拒绝、撤销与停止样本；样本只含既有审计字段，不含密钥和对话正文，账户之间隔离。
- 决定只在 ready 任务上发生；goal 不可变或没有可决定的下一步时返回 done，不写审计行。

检查记录：

- `node --test commercial/core-decide.test.mjs`：4 项全部通过。覆盖授权内派发与 allowed 样本、三类高风险动作 full 授权仍停下、撤销后重放在多个后续时间点持续拒绝且重新授权后恢复、过期授权重新要求授权、无授权要求授权、离线能力不报完成、模型回复拒绝、账户隔离与样本字段不含任务正文。
- 聚焦回归：`node --test commercial/orchestration.test.mjs commercial/authorization.test.mjs commercial/core-agent.test.mjs commercial/core-plan.test.mjs commercial/memory.test.mjs commercial/task-criteria.test.mjs commercial/task-acceptance.test.mjs commercial/task-state.test.mjs commercial/core-export.test.mjs commercial/acceptance-1.0.test.mjs`：45 项全部通过。
- 既定 Runtime 生命周期回归（`server/core-dispatch.test.ts`、`server/runtime/store.test.ts`、`server/desktop-runtime-turns.test.ts`、`server/runtime/runtime.test.ts`、`server/runtime/scenarios.test.ts`）：130 项全部通过。
- `pnpm test:site`：214 项中 213 通过、0 失败、1 项因 PostgreSQL 不可达跳过；`core-decide.test.mjs` 已加入该固定入口。入口无失败不等于真实 Runtime、桌面／云联动或 1.0 产品场景已客观验收。
- `pnpm lint`：0 warnings、0 errors。

明确未做项：本次没有跨能力的自主规划（只从已授权动作中选择，不替用户选定能力），没有主动触发（decide 由 API 调用驱动，没有新增任何对外主动动作或定时跟进），没有实现阶段 6 的持续跟进与阶段 7 的 1.0 产品验收；失败经验粒度、Thread 目标上下文共享等未决问题仍按 OPEN_QUESTIONS.md 保持未决。本记录只证明授权内自主决定、停止与审计样本的局部检查，不把阶段 5 写成完整产品链已经验收。

### 阶段 6：长期持续跟进

**【1.0 要求】** 任务：长期目标在单次任务之后继续被负责。失败、阻塞和需要用户决定的点会再次出现在用户面前。主动跟进的触发仍按未决问题处理，没有答案之前不增加新的对外主动动作。

前提：阶段 5 的授权边界可用。阶段 0 里例行状态一致性那条线索已被分类，避免把未解释的 running 当成跟进。

验收：核心场景里，一件长期事务跨越一次失败后仍有可解释的下一步。状态与进程结果一致。

失败条件：跟进消息把未验收的步骤说成完成。失败进程在持久化状态里仍是 running，且没有记录原因。

交付物：一条跨越多步、含一次失败或一次提问的跟进记录。

#### 2026-12-13 长期持续跟进实施记录

本次对照分支是 `feat/stage6-long-term-followup`，基于阶段 5 的 PR #79（head `afe2058b6d76d4e2f8597da6103a6b6a634afef3`），环境为 Node `24.24.0`、pnpm `10.33.0`。PR #74、#75、#76、#77、#79 均未合并，本分支没有修改 `main`。

动手前在 GitHub 检索了长期目标跟进视图与 agent follow-up 方向的可复用实现：代码检索服务返回分片错误，仓库检索无匹配结果，按复用约定未发现可引入的方案。按模块 6 的要求先读了 `server/routines.ts` 与 `docs/proactive-routines.md`：harness 的 routines 以 bot 工作区（botId、groupId、OwnedFile、DATA_DIR、已连接应用）为单位，与商用层的账户隔离和 pay 快照模型不兼容，本次不沿用 routines、也不另建节奏，只在商用层做只读派生的跟进视图；「复用 routines 还是另建节奏」与「主动跟进触发」两个未决问题保持未决。

实现范围：

- `GET /api/core-agent/goals/:goalId/follow-up`：只读派生的目标级跟进视图，不触发任何新的对外动作。返回目标本体、可解释的下一步 `next`、需要用户出现的停顿点 `attention`、是否仍有授权内可自主决定的下一步 `decideable`，以及收窄到该目标的跟进记录 `records`。
- 读取时先对 running／verifying 任务做安全对账：有 Runtime 记录的按实况落状态与证据；没有任何 Runtime 记录的一律落 blocked，写入原因「这一步中断了，没有再次执行。」并写一条 decision 为 `blocked` 的审计行。没有沿用 `recoverInterrupted`——它在服务重启时把不可收养的 running 全部封掉是对的，但在存活读取上会把正常执行中的任务也封掉。
- 失败、待点头、待授权、阻塞、暂停各自进入 `attention` 并给出可解释下一步：失败显示为失败并说明恢复方式还没有决定，不显示成仍在运行或已经完成；legacy 计数完成只显示为「观察到执行证据」，`completion.basis` 为 `legacy_execution_counts` 且不计为验收。
- `records` 复用 `listAccountActivity`，为其新增可选的 targetRef 集合过滤参数，把账号级时间线收窄到一个目标及其任务；记录只含既有的脱敏字段，不含任务正文与密钥，目标之间相互隔离。
- 仍有授权内、能力可用、非点头的下一步时 `decideable` 为 true、`next` 为 null（不需要打扰用户）；目标下没有要继续的步骤时 `next` 为 done。

检查记录：

- `node --test commercial/follow-up.test.mjs`：3 项全部通过。覆盖跨一次完成与一次失败的跟进记录（legacy 完成不计为验收、失败可解释、记录不含任务正文、其他目标的决定不混入）、无 Runtime 记录的 running 落 blocked 并记录原因、点头停止／授权内可自主决定／目标完成三种读法、陌生人访问 404。
- 聚焦回归：`node --test commercial/core-agent.test.mjs commercial/core-plan.test.mjs commercial/core-decide.test.mjs commercial/follow-up.test.mjs commercial/task-criteria.test.mjs commercial/task-acceptance.test.mjs commercial/orchestration.test.mjs commercial/authorization.test.mjs`：34 项全部通过。
- 既定 Runtime 生命周期回归（`server/core-dispatch.test.ts`、`server/runtime/store.test.ts`、`server/runtime/runtime.test.ts`、`server/runtime/scenarios.test.ts`、`server/runtime/import-legacy.test.ts`）：132 项全部通过。
- `pnpm test:site`：217 项中 216 通过、0 失败、1 项因 PostgreSQL 不可达跳过；`follow-up.test.mjs` 已加入该固定入口。入口无失败不等于真实 Runtime、桌面／云联动或 1.0 产品场景已客观验收。
- `pnpm lint`：0 warnings、0 errors。

明确未做项：本次没有新增任何主动对外动作或定时触发，跟进视图只在被读取时派生；失败恢复策略、主动跟进触发条件、是否复用 harness routines 均按 OPEN_QUESTIONS.md 保持未决；没有实现阶段 7 的 1.0 产品验收。本记录只证明只读跟进视图与存活读取安全对账的局部检查，不把阶段 6 写成完整产品链已经验收。

### 阶段 7：1.0 产品化验收

**【1.0 要求】** 任务：用核心验收场景做一次产品化验收。桌面和云都要出现在同一次长期目标里，除非该目标在授权上明确只使用其中一侧。

前提：阶段 1 到阶段 6 的交付物都在，并且阶段 0 的基线仍然说明当时的测试分类。

验收：用户原话「帮我长期负责某件事情。」在授权内走完理解、规划、执行、核验和跟进。每一步都有可复查证据。购买开关、安装包签名和线上部署是否打开，不由这次文档推断；代码里的 `PAYMENTS_OPEN` 仍以源码为准。

失败条件：用聊天界面的功能数量代替场景。用 `test:site` 通过代替这次验收。用 `471f0a6d` 的存在代替验收记录。

交付物：一份验收记录，写明提交、环境、授权、证据、验收 outcome 和仍未关闭的未决问题。

#### 2026-12-14 1.0 产品化验收记录

本次对照分支是 `feat/stage7-product-acceptance`，基于合并 PR #81 后的 `main` 顶点 `25208f071746bffbd9185a4e92213adb46540dff`（阶段 1–6 交付物与 follow-up GET 只读化修复都在主干）。环境为 Node `24.4.1`、pnpm `10.33.0`、Linux x64 沙箱。本记录对应的验收场景以测试形式固定在 `commercial/acceptance-1.0.test.mjs`，可用 `node --test --test-name-pattern='scenario G' commercial/acceptance-1.0.test.mjs` 重跑；本次没有修改任何产品代码，唯一改动文件是该测试与本文件。

核心场景「帮我长期负责某件事情。」以用户原话「帮我长期负责整理季度复盘。」进入，在同一个长期目标里同时出现桌面与云两侧，并在授权内走完整条链：

- 理解与规划：原话经 `POST /api/core-agent/plans` 成为草稿计划（拒绝模型代答伪造的同意不是本场景步骤，已由 `core-plan.test.mjs` 覆盖），用户 `accept` 后物化为恰好一个目标、四个 ready 任务，计划历史为 `create → accept`。
- 执行·桌面侧：「收集材料」带结构化验收条件（真实命令、退出码 0、输出匹配）。工具宿主实际启动 Node 子进程执行该命令，Runtime 留存 `commandResults`（不含任何 `passed` 自报字段），`acceptance.outcome` 为 `completed`，`completion.basis` 为 `structured_acceptance`、`verified` 为 `true`，随后才写入项目级 verified 记忆。
- 执行·云侧：同一目标内「核对一笔开销」走 `company-hosted-chat` 的云端 spend，先点头再执行，`execution.location` 为 `cloud`；该任务没有结构化条件，如实显示 `completion.basis` 为 `legacy_execution_counts`、`verified` 为 `false`，不算验收。
- 失败：「整理记录」的工具宿主真实抛错，任务进入 `failed`，跟进视图把失败显示为失败并给出可解释下一步（恢复方式还没有决定），不显示成仍在运行或已经完成。
- 授权内自主决定：「跟进归档」是唯一 ready 任务时，`POST /api/core-agent/goals/:id/decide` 在 auto 授权内返回 `decided: allowed` 并派发，任务停在 `verifying` 等待桌面回写证据。
- 跟进：重复调用 `GET /api/core-agent/goals/:id/follow-up`，前后对 pay 快照全文比对完全一致（tasks／dispatches／audit／memories 无任何写入），verifying 任务按存储状态如实展示；删除 Runtime 记录文件后，显式调用 `POST …/follow-up/reconcile` 才把它对账为 `blocked` 并写入 `decision: blocked` 审计，再次 GET 能看到 blocked 停顿点与原因「这一步中断了，没有再次执行。」。
- 证据可复查：`GET /api/core-agent/activity` 里同一目标的记录同时出现 `desktop-runtime`（桌面）与 `company-hosted-chat`（云），覆盖允许、执行、失败、对账 blocked 各决策，且不包含桌面配对令牌；`GET /api/core-agent/export` 保持同样的状态语义并携带 verified 记忆；另一个账号对目标、跟进视图与 reconcile 全部得到 404。

一次实际运行的样本为：plan id `a2f315a6-29dc-4fcc-a402-4b3fd8601c2e`，goal id `d0a86738-d83c-41b1-8629-648b7d0e402f`，任务 id 依次为 collect `9abb918e-7dfd-45fb-b5bd-f788625771c1`、spend `c1e97f1e-a89e-4acb-850a-afb552a937b7`、failed `31212bff-092e-4cb2-b1a1-32dab6e4eaa4`、reconciled `5e794716-ca98-40ad-b74c-0d57ea142280`，verified 记忆 id `c23d85fc-cbcc-4b71-ab5e-2225a5560376`（测试每次重跑都会生成新的 id，样本仅说明一次实跑的形状）。

检查记录：

- `node --test commercial/acceptance-1.0.test.mjs`：8 项全部通过（场景 A–G 与支付进程注入检查）。
- `pnpm test:site`：219 项，218 通过、0 失败、1 项因 PostgreSQL 不可达跳过（既有基线，与合并前一致）。
- 既定 Runtime 生命周期回归（`server/core-dispatch.test.ts`、`server/runtime/store.test.ts`、`server/runtime/runtime.test.ts`、`server/runtime/scenarios.test.ts`、`server/desktop-runtime-turns.test.ts`）：130 项全部通过。
- `pnpm lint`：0 warnings、0 errors。
- `pnpm broker:test` 在本沙箱为 102 项中 43 通过、59 失败；失败以沙箱对外网隔离导致的上游 503／`network connection lost` 为主，另含阶段 1 已分类的既有安装令牌哈希断言失败（`hashes installation tokens before storage`）。本次改动文件与 `cloudflare/composio-broker` 无交集，该结果不是本次改动的回归。
- `pnpm test:electron`（既有文案断言与缺 X Server）、完整 `typecheck`（2.5GB 堆内存耗尽）、全量 Vitest（无最终汇总）维持阶段 1 记录的既有分类，本次未复跑，不能用本记录关闭。

仍未关闭的未决问题：主动跟进触发条件、失败恢复策略、是否复用 harness routines，均按 OPEN_QUESTIONS.md 保持未决。本次新观察到一条已知语义，记录但不扩大范围：桌面任务异步完成时，最后一条审计决策停在派发时的 `running`／`allowed`，verified 证据挂在同一 dispatch 行上一并展示；`completed` 决策只在同步完成路径写审计。跟进取景与导出展示的任务状态以存储状态为准，不受审计措辞影响。

明确未做项：购买开关仍以源码 `PAYMENTS_OPEN = false` 为准，安装包签名与线上部署是否打开不由本记录推断；场景 G 是隔离环境里的产品化验收，不等于真实桌面客户端、真实云主机与真实支付链路的上线验收。本记录没有引用 `test:site` 通过数代替场景验收，也没有用功能数量代替场景；`471f0a6d` 仍不是可靠工程基线。

### 附：2026-12-14 既有基线问题分类补充

阶段 1 记录的四个未完成项本次逐一分类，结论、证据与仍待决定项如下。分类本身只形成记录，除 broker 测试断言外不改动任何代码，不扩大范围。

- **`pnpm broker:test` 安装令牌哈希断言（已修复）**：根因是测试里的 sha256 金值自引入提交起就写错了。`sha256("lingqitu")` 的正确值是 `4ce9bf7d3d5ebe222880e2b8fbec2d6fdf6d1388a4be48df641902156917c687`，测试原来断言的 `63c74f70…` 与任何实现都不符；`cloudflare/composio-broker/src/common.ts` 的 sha256 是标准 Web Crypto 实现，没有任何生产代码或迁移引用错误值。本次仅修正该测试断言一行，未改实现、未降低断言标准。另确认一个环境前提：同一棵代码树在 Node 24.4.1 上有 58 项失败（`column index out of range`、`no such table` 等），属 `node:sqlite` 实验接口的版本漂移而非代码缺陷；在 Node 24.24.0 上套件 102 项全部通过，broker 套件因此要求 Node ≥ 24.24.0。
- **全量 Vitest「无最终汇总」（已分类为规模问题，非挂起）**：根 Vitest 配置的 9 个 include 共 2558 个测试文件，默认单 worker 串行执行；仅 `server/index.test.ts` 一个文件就需要 143 秒。运行十余分钟只完成一个文件属于该规模下的预期吞吐，不是进程失去进展。完整全量汇总需要更长时间窗口或显式提高 `LINGQITU_VITEST_WORKERS` 并发后复跑，本次未取得全量最终结果，该项保持已分类、未关闭。
- **全量 Vitest 中 24 个 boat 相关失败（已分类，根因是一个真实功能问题，待产品决定）**：`server/index.ts:96` 为 `import * as boat from "./aliyun-computer.ts"`（阿里云电脑提供方），而 `server/routes/config.ts:2` 为 `import * as boat from "../boat.ts"`（box.dev 提供方）；两者暴露同名 `boat.*` 接口但判定逻辑不同。配置路由用 box.dev 实现校验并保存 Boat token（写入 config.json 与 `BOX_TOKEN` 环境变量），而 `loadConfig()` 之后状态接口与机器人云电脑接口全部走阿里云实现，其 `boatConfigured` 只认阿里云六个环境变量。结果是保存成功的 Boat token 在状态接口永远显示未配置。已用真实服务与 stub 复现：PUT 返回 200、config.json 含 token、GET 仍报 `configured: false`。云电脑提供方统一为 box.dev 还是阿里云属于产品决定，本次只记录不改代码；这 24 项失败在该决定落地前保持已分类、未修复。
- **完整 `typecheck`（部分推进，未关闭）**：分阶段复跑后，`tsc -b` 在 3GB 堆下通过；`tsc -p tsconfig.server.json` 单独运行仍超出沙箱 280 秒时限，无法完成。比阶段 1 的「2.5GB 堆内存耗尽」前进一步，但服务端 tsconfig 的完整结果仍未取得，保持未关闭。
- **`pnpm test:electron` 缺 X Server（该项关闭，余下既有失败仍分类保留）**：在 Xvfb 下复跑，1958 项中 1932 通过；13 项为阶段 1 已分类的既有文案／路径顺序断言失败，另有 4 个测试文件在 Xvfb 下挂起未产出结果。「缺少 X Server 导致图形进程无法启动」不再成立；13 项既有失败与 4 个挂起文件保持已分类、未修复。

#### 2026-12-15 阶段 0 复核

主干为 `d69c26c`，各项在独立工作树按 PR 提交验证。Linux x64、Node 24.22.3、pnpm 10.33.0。根目录冻结锁文件安装通过。以下为定向结果，整体验收继续以完整 CI 和真实环境为准。

| 项目 | 本次验证 | 待验收 |
| --- | --- | --- |
| #85 工程基线 | Broker 四个文件在 main 为 101 通过、1 个哈希断言失败，在 `5b81167` 为 102 通过。Node 24.22.3 已复现通过，因此先前的 24.24.0 记录属于通过样本。该 PR 工作树的 `tsc -b` 与 `tsc -p tsconfig.server.json` 均通过（4GB 堆上限）。 | [旧 CI](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/49170523558) 和 [main CI](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/49457445601)；整套门禁仍待通过。 |
| #86 阿里云 | 复用两项 localhost fixture，覆盖账户登录、零额度拒绝、同账号共用实例、休眠和唤醒；定向 6 项通过。服务端全量类型检查发现 fixture JSON 是 `unknown`，由 `dcd064b` 修正并通过完整服务端类型检查。 | `server/index.test.ts` 和其他旧端到端用例仍需逐项移植；真实 ECS 生命周期未验收。 |
| #84 工程入口 | `ac9bf12` 的站点套件 218 通过、1 跳过，工程入口与 CI 范围定向合计 186 项通过。Vite 生产构建在 4GB 堆上限下 1 分 2 秒完成；旧、现预览 URL 返回相同 HTML。 | 生产构建仍有既有 CSS 和分包警告；[该 PR 的全量 CI](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/49168633204) 有失败。 |
| #87 专业 Bot | 定向派发和桌面 Runtime 重跑 9 项通过，能力注册和验收场景 10 项通过。轮询检查当前指派和在本机启用的目标，授权按能力、动作和资源范围匹配。一次定向运行少收到一条桌面证据，重跑通过。 | 驱动目前上报 `input.instanceId`，真实 Bot 注册表还未接入。库存 POST 仍覆盖整份库存，跨桌面唯一领取和当前 revision 证据绑定尚未解决。真实配对桌面和两个 Bot 执行待验收。 |
| #88 标题栏 | `e29dccf` 仍有 Daylight 色值失败，`2964517` 对齐为 `#fcfcfe` 后原测试 10 项通过。 | Windows 原生标题栏目视检查。 |
| #90 实机归档 | 42 张 PNG 和 1 段视频的 SHA256 全部通过。图片均为 1920×1080，视频完整解码、时长 109.467 秒。 `e396c2b` 标出浅色搜索和深色通用设置缺图。 | 两处缺失状态待补拍。 |
| #91 额度 | `943af9e` 的语言目录校验通过，桌面 7 项、网页 9 项通过。余额响应按会话和请求编号核对，桌面使用服务端余额和累计购买字段。 | 真实多端截图与全部语言文案验收。账本尚无可直接用于本界面的已结算消耗字段。 |
| #92 按压反馈 | 补上页面隐藏场景，定向 5 项测试通过。 | Electron 实机前后录屏。 |
| #41、#49、#50 历史提案 | 将适用于当前主干的 README、官网、帮助及法务草案文案整合到 [#93](https://github.com/yeyunzhou19-cloud/LQT/pull/93)，站点定向 9 项通过。 | 备用路径启用条件、数据范围和告知方式仍需运营方核实。 |

[CI 的失败注解](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/49170523558) 仍可查阅。完整日志下载重定向返回 403。以下为已核对的例子，保留各自的失败原因和待办：

- 第 1 分片包含 `KeysPage.dom.test.ts:164` 与 `:197` 的空 DOM 目标、`windows-desktop-path.test.ts:114` 的路径断言，以及 `safety-floor.e2e.test.ts:54` 的权限回复超时。前两个测试文件已在本地复跑，12 项通过，上述 3 条断言或 DOM 失败均复现。
- 第 3、4、6 分片的云电脑问题涉及 `cloud-computer-lazy.e2e.test.ts:64` 的 fixture 等待超时、`index.test.ts:4277` 的空实例清单、`cloud-home-server.test.ts:163` 的配置状态差异。正式账号云电脑采用阿里云 ECS，Boat relay 继续承担独立兼容职责。
- 渲染器冒烟仍有团队回合、房间回合和 Bot 工具结算失败。Browser Driver S4 的页数断言与 DEB 安装升级分别保留在各自 CI 作业，需独立复现。

复跑命令在对应 PR 工作树执行：

- Broker：`node node_modules/vitest/vitest.mjs run --config cloudflare/composio-broker/vitest.config.ts`
- ECS：`node node_modules/vitest/vitest.mjs run server/account-computer-session.test.ts server/testing/aliyun-ecs-stub.test.ts`
- 工程入口：`node scripts/run-site-tests.mjs`、`node node_modules/vitest/vitest.mjs run scripts/run-site-tests.test.mjs scripts/ci-scope.test.ts` 和 `NODE_OPTIONS=--max-old-space-size=4096 node node_modules/vite/bin/vite.js build`
- Bot：`node node_modules/vitest/vitest.mjs run server/core-dispatch.test.ts server/desktop-runtime-turns.test.ts` 和 `node --test commercial/capability-registry.test.mjs commercial/acceptance-1.0.test.mjs`
- 界面和网页：`node node_modules/vitest/vitest.mjs run` 分别运行 `electron/skin-overlay.test.mjs`、`src/components/LingqituAccount.quota.test.ts`、`src/lib/press-feedback.test.ts`。网页文案和额度走 `node --test site/app-pay.test.mjs`，语言目录用 `node scripts/generate-locale.mjs --check`。

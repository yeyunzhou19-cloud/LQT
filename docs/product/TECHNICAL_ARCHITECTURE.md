# 技术架构与模块关系

本文对照 2026-12-04 的默认分支 `471f0a6d6f047afcb643115ae1c0a836579d4875`。该提交不是可靠工程基线。本文写模块关系，供以后的实现先读现有代码。它不授权按 PRD 另起一套系统。

## 总原则

**【长期愿景】【CONFIRMED】** 身份、记忆、决策和执行不应全部绑死在桌面界面上，也不应绑死在单一 Runtime 上。**【长期愿景】【PROPOSED】** 具身智能如果以后出现，也是另一种执行或感知位置，不是另一个身份。它不在 1.0 里，见决策 R4。

**【1.0 要求】** 桌面和云都是产品形态里的执行位置。调度由系统选择怎么执行。用户授权限制这个选择。

**【当前代码实现（已核对）】** 仓库同时有两层，本次都核对到了文件，没有把它们合并：

1. Harness 层：Electron 桌面应用、`server/` 里的 Bot 回合、`server/runtime/` 的作业合同、本机数据目录。根 README 把这一层讲成本地优先的多 Bot 消息应用。
2. 商业 Core Agent 层：`commercial/` 里的账号、目标、记忆、派发、验收和公司云。文件头使用 core agent、主助理、公司云这些词。

**【待确认】** 这两层哪一层是用户打开产品时的默认路径，根 README、未合并的 #49/#50 和 2026-12-04 产品定义说法不同。架构上两层都在这个提交里。产品入口以哪一层为准，待确认。

**【已确认决策】【CONFIRMED】** 以后的改动在这个仓库上增量进行。新的目标、记忆或验收应接上已有模块，而不是平行再造一个 Runtime。

## 身份、记忆、决策、执行的位置

下面四件事在代码里已经分开落在不同模块。这是当前结构，不是「已经满足长期愿景」的结论。

| 关注点 | 当前能指到的位置 | 本次核对到的范围 |
| --- | --- | --- |
| 商业身份 | `commercial/core-agent.mjs` 的 core agent 行；导出在 `commercial/core-export.mjs` | 一个账号选取创建最早的一条活记录。显示名默认「主助理」。 |
| Bot 身份 | `shared/wire.ts` 的 `WireBot` | 有 id、thread、soul、模型、可见性。一个安装可以有多个 Bot。 |
| 用户级记忆 | `commercial/memory.mjs` | 存在账号的 core agent 上。不读取 Bot 工作区文件。 |
| Bot 记忆 | `docs/memory.md` 所描述的 `~/.lingqitu/workspaces/<botId>/` | 文档写明是本机 Markdown。本次没有打开一个真实用户目录。 |
| 决策与授权 | `commercial/authorization.mjs`、`commercial/nod.mjs`、`docs/approval-levels.md`、`server/runtime/level.ts` | 商业策略、点头和 harness 审批等级都在。它们的产品对应关系待确认。 |
| 执行 | `commercial/orchestration.mjs`、`server/core-dispatch.ts`、`server/runtime/runtime.ts` | 派发进入账号自己的 `runtime.db`。执行函数由调用方传入。 |

**【当前代码实现（已核对）】** `server/core-dispatch.ts` 的 `DispatchRequest.location` 类型是 `"cloud" | "local"`。执行内容来自请求里的 `execute` 函数。身份字段不在这个请求的位置枚举里。因此，就这个类型而言，执行位置和 core agent 身份不是同一个字段。

**【调查事实/待验证线索】** #72 正文写 `server/index.ts` 仍是 15630 行，并且那次改动没有改这个文件。本次 `wc -l server/index.ts` 的结果是 15630。这只说明行数与 PR 正文一致。行数不是架构边界。

## 已存在的基础，以及本次核对的程度

简报要求把下列基础记成「仓库里以某种形式存在」，并说明在场、部分、还是未能核对。下面不把它们写成生产成熟。

### Bot 与 Thread

**【当前代码实现（已核对）】** `shared/wire.ts` 定义 `WireBot` 与 `WireTask`。`WireBot` 有当前 `threadId`，以及可选的 `mainThreadId`。`WireTask` 的注释写：一条任务是一段有自己上下文、thread 和 provider session 的对话。`shared/runtime-events.ts` 把 `ThreadId` 定义成 `string`。

**【当前代码实现（已核对）】** 这是在场的数据形状。它没有定义产品上的 Goal 与 Thread 必须是什么关系。该关系仍是未决问题。

### Runtime

**【当前代码实现（已核对）】** `docs/runtime-contract.md` 描述一套作业记录、生命周期和唤醒通道，实现位于 `server/runtime/`。`server/runtime/types.ts` 被该文档点名为 Assignment 的类型文件。`server/runtime/runtime.ts` 与 `server/runtime/store.ts` 存在。文档写存储使用 SQLite 的 `runtime.db`，测试可用 `:memory:`。本次没有重跑 `server/runtime/*.test.ts`。

**【当前代码实现（已核对）】** 文档中的生命周期包含 queued、running、completed、failed、cancelled、waiting、needs_input。这是 harness 作业合同里的词。商业任务还有另一套状态，见下一节。两套词都在仓库里，阶段 2 要求把它们的语义写清楚，目前那份对照还不存在。

### 桌面 Runtime 与云 Runtime

**【当前代码实现（已核对）】** 桌面壳是 Electron，`package.json` 的 `main` 是 `electron/main.mjs`。商业能力目录把「已登录桌面」和「操作这台电脑」标成 `environment: "local"`，把「公司云托管对话」标成 `environment: "cloud"`。MCP 能力可以按 `runsOn` 取 `cloud` 或 `local`。

**【当前代码实现（已核对）】** `commercial/desktop-evidence.mjs` 负责已配对桌面向公司云回写观察。文件头写明：正文是次数、已经观察到的工具行和清洗后的相对路径；它不编造工具次数、路径、文件正文或命令结果；也不点名验收条件。

**【当前代码实现（已核对）】** `commercial/local-execution.mjs` 的默认是关闭且未确认。未付款时拒绝，文案是「购买后才能操作这台电脑。」确认文案说明操作期间屏幕截图会发给模型。

**【调查事实/待验证线索】** 云电脑、国内线路和公司密钥的实现分散在 `commercial/domestic-computer.mjs`、`commercial/aliyun-computer.mjs`、`commercial/computer.mjs`、`commercial/lk666-desktop.mjs` 等文件。本次打开了目录和部分测试引用，没有把这些文件通读成「线上云电脑已经可用」。真实部署状态不知道。

### 权限审批

**【当前代码实现（已核对）】** `docs/approval-levels.md` 描述 Bot 的审批等级，并写明默认从 Full access 开始；托管公司工作区的默认仍是 Ask。`commercial/nod.mjs` 把花钱、对外发送和删除从完全访问里分开，只有确认才授予。`commercial/authorization.mjs` 在审批模式之前做策略，并声明本模块自己不允许工具。

**【当前代码实现（已核对）】** 这是部分对齐：高风险点头在商业模块里有代码；harness 文档仍把许多 Bot 的默认等级写成 Full access。默认权限以哪份说明为准，待确认。

### 记忆维护

**【当前代码实现（已核对）】** 有两套。

- Bot 记忆维护写在 `docs/memory.md`：`MEMORY.md`、主题文件、归档、每日日志、召回和整理。文档指向 `server/workspace.ts` 的行数与字节上限。本次没有逐行核对 `server/workspace.ts`，所以该文档里的具体数字保持为文档记载，不在这里复写成新的核对结论。
- 用户级记忆在 `commercial/memory.mjs`，随 #65 于 2026-11-30 合并进默认分支。它做冲突、过期、纠正和导出。它不合并 Bot 文件。

两套的产品关系见 [MEMORY_AND_CONTINUITY.md](MEMORY_AND_CONTINUITY.md)。

### 例行任务

**【当前代码实现（已核对）】** `server/routines.ts` 存在，并引用日程、恢复、执行和运行状态。`docs/routine-schedules.md` 与 `docs/proactive-routines.md` 描述用户可见的日程和「Keep an eye on my day」。`docs/proactive-routines.md` 写这条例行由 `server/routines.ts` 运行，可以在桌面、无界面和 Cloud 上跑。本次没有把它接到商业长期目标上。

**【调查事实/待验证线索】** 简报记录 Nightly 进程失败后，持久化例行状态仍显示 running。本次在 `server/routines.ts` 看到状态会被设为 `"running"`，但没有定位到 Nightly 失败后的那次具体不一致，也没有复现。不能把「文件里有 running 这个词」写成缺陷已经找到。

### Webhook

**【当前代码实现（已核对）】** `server/webhooks.ts` 定义 Webhook 触发器、密钥封存和投递类型。同目录还有 `server/webhook-ingress.ts`、`server/webhook-requests.ts`、`server/webhook-address.ts`。`docs/runtime-contract.md` 把 webhook 列为作业来源之一。本次没有发一次真实 HTTP 回调。

### MCP

**【当前代码实现（已核对）】** `docs/mcp-server.md` 描述桌面应用自带的本地 stdio MCP 服务，`package.json` 有脚本 `mcp`。文档写 v1 不能批准请求、不能记住权限授予、不能删除数据、不能导入团队、不能改凭据、不能控制电脑或 VM 的生命周期。

**【当前代码实现（已核对）】** 另一处 MCP 是商业能力目录里的 `mcp:<name>` 工具，见 `commercial/capability-registry.mjs`。它和桌面自带的 lingqitu MCP 服务不是同一个文件。#71 正文还写到一个限制：公司任务的桌面回合只能看到 `config.json` 里的 `mcpServers`。那次 PR 声明没有修这个限制。本次没有另做实验去证明这个限制仍然存在，把它保留为 PR 正文记载。若以后的阅读与 #71 冲突，待确认。

## 商业任务、派发和验收

**【当前代码实现（已核对）】** `commercial/core-agent.mjs` 的文件头写明这些规则：

- 行在付款快照里，只有该账号的用户 id 能读。
- 目标状态只随用户动作变化：编辑、暂停、继续、完成、归档。
- 新任务是 ready，不是 running。模型回复不能完成目标或任务。
- 客户端传来的 assignee 和 runtime id 会被丢掉。派发行才是 runtime assignment id 的来源。
- 可选的 `criteria` 放在 `doneWhen` 旁边，不从那句自然语言解析出来。
- 任务视图包含计算出来的 acceptance。这个计算不是任务状态。

**【当前代码实现（已核对）】** `commercial/task-criteria.mjs` 与 `commercial/task-acceptance.mjs` 在 #71、#72 之后提供版本化条件和只读结果。没有结构化条件时，`evaluateAcceptance` 返回 `outcome: "no_criteria"`。四种判断函数是 `validateFileOutput`、`validateCommandExecution`，以及文件中部的外部重读和人工确认判断。本次读到了文件输出和命令执行的开头：没有正文或命令结果时结果是 `inconclusive`。文件头写明这些函数不读写外部系统。

**【当前代码实现（已核对）】** `commercial/orchestration.mjs` 写明：模型文本不能把任务标成完成；花钱、对外发送和删除仍要点头；工作、skill 和 MCP 使用同一次派发；桌面或 runtime tool host 写执行证据；派发行保留当时的条件副本；次数仍决定完成。

**【待确认】** 「次数仍决定完成」和「结构化验收的 `completed` 不是任务状态」同时写在当前代码里。两边都是这个提交的文件头，不是互相否定的传闻。它们如何对用户显示成一个状态，待确认，并属于路线图阶段 2。

## 导出与七日保留

**【当前代码实现（已核对）】** `commercial/core-export.mjs` 的 `TASK_FIELDS` 包含 `doneWhen` 与 `status`，不包含 `criteria`。`DISPATCH_FIELDS` 不包含 `evidence` 或 `observations`。`MEMORY_FIELDS` 包含类型、内容、来源、置信度、状态、范围、有效期和更新时间。

**【当前代码实现（已核对）】** `commercial/retention.mjs` 的七日历史字段同样列出任务的 `doneWhen` 与 `status`，没有列出 `criteria`。派发历史字段没有列出观察。文件头写明：带 `retainUntil` 的行不出现在活查询里，以后的清除再删掉它。`AUDIT_RETENTION_MS` 在 `commercial/authorization.mjs` 里是 7 天。

**【调查事实/待验证线索】** #71 与 #72 的正文都把「导出和备份字段名单还没带上 criteria 与观察」写成发布前要补的兼容缺口。本次源码与这个说法一致。本次没有检查线上备份文件。

## 购买开关与版本号

**【当前代码实现（已核对）】** `commercial/pay/server.mjs` 有 `const PAYMENTS_OPEN = false`。多个测试断言这个常量仍是 false。本次没有改它，也没有核对支付服务是否在别处打开。

**【当前代码实现（已核对）】** `package.json` 的 `version` 是 `0.1.152`，由提交 `87743cb` 于 2026-11-11 写入。`site/index.html` 写「版本 0.1.151」，下载链接是 `https://downloads.vgyryo.com/desktop/lingqitu-0.1.151-setup.exe`。

**【待确认】** 简报记录的公开安装包版本是 0.1.151，与站点 HTML 一致，与 `package.json` 不一致。本次没有下载该安装包，不知道文件服务器上的字节是哪一版。未合并的 #41 与 #49 还把链接写成 `https://vgyryo.com/packages/lingqitu-0.1.151-setup.exe`。站点 HTML 与那两个 PR 的 URL 也不相同。

## 未能核对的事项

**【调查事实/待验证线索】** 本次没有启动桌面应用，没有登录公司云，没有派发真实任务，没有重跑测试。因此下面这些保持不知道：真实 Runtime 端到端是否走过、Guest 等待的当时返回值、Nightly 状态不一致的条件、全量测试 59 个失败文件的分类、线上部署是否与这个提交相同。

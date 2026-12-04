# 术语

每个词都分开写产品概念和这个仓库里的实现。两边不一致时直接写出差异。Goal、Project、Task、Thread 的关系仍未决定，见 [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md)。本表不发明数据模型。

对照提交是 2026-12-04 的 `471f0a6d6f047afcb643115ae1c0a836579d4875`。它不是可靠工程基线。

## Core Agent

**【已确认决策】【CONFIRMED】** 产品概念：用户自己的、长期存在的通用 Agent。用户把目标交给它。它理解、规划、选择工具和 Runtime、在授权内执行、核验并持续跟进。一个用户对外面对的是这一个，而不是一排要自己管理的 Agent。

**【当前代码实现（已核对）】** 代码里的 core agent 在 `commercial/core-agent.mjs`。一个账号选取创建时间最早的一条活记录。标识是 UUID，不是模型 id。默认显示名是「主助理」。

**【待确认】** 产品语言的 Core Agent、代码里的 core agent、界面上的「主助理」，以及 harness 里的第一个 Bot，是不是同一个对象，待确认。

## Bot

**【当前代码实现（已核对）】** 产品文档没有把 Bot 定义成用户要日常管理的第二个产品对象。**【已确认决策】【CONFIRMED】** 用户不应被迫手工管理多个 Agent。

**【当前代码实现（已核对）】** 代码里的 Bot 是 `shared/wire.ts` 的 `WireBot`：有 id、thread、soul、模型和可见性。一个安装可以有多个 Bot。根 [README.md](../../README.md) 把产品讲成一组 Bot。`docs/proactive-routines.md` 还写到名为 lingqitu 的 Bot 和 Chief。

**【待确认】** 这些 Bot 是 Core Agent 的内部执行者，还是用户直接管理的联系人，仓库叙述不一致。两边都保留。

## Thread

**【当前代码实现（已核对）】** 代码里 `ThreadId` 在 `shared/runtime-events.ts` 是 `string`。`WireBot` 有当前 `threadId` 和可选的 `mainThreadId`。`WireTask` 的注释写：一条任务是一段有自己上下文、thread 和 provider session 的对话。

**【未决问题】** 产品上 Thread 与 Goal、Project、Task 怎样划分，还没有答案。本词条不规定它们的包含关系。

## Runtime

**【已确认决策】【CONFIRMED】** 产品概念：执行发生的位置。桌面、云和其他 Runtime 都是位置。身份、记忆和决策不因此变成某一个 Runtime 的私有物。系统在授权内选择怎么执行。

**【当前代码实现（已核对）】** 仓库里至少有两处用这个词。`docs/runtime-contract.md` 和 `server/runtime/` 描述 Bot 之间的作业记录、生命周期和 `runtime.db`。`server/core-dispatch.ts` 的 `location` 是 `"cloud" | "local"`。商业能力目录用 `environment: "cloud"` 或 `"local"` 标记公司云托管对话、已登录桌面和本机电脑。

**【待确认】** 作业合同里的 Runtime 和商业派发里的 Runtime 是否已经是同一套状态机，待确认。阶段 2 要求写出对照，那份对照还不存在。

## Memory

**【1.0 要求】** 产品概念：Core Agent 继续理解用户和目标时使用的、可纠正的记录。它包括事实、偏好、目标与任务、执行经验和能力工具等方面的研究项。它带有来源、置信度和更新时间。它不是聊天日志数据库的别名。

**【当前代码实现（已核对）】** 代码里有两套。`commercial/memory.mjs` 是账号上的用户级记忆，类型为 `fact`、`preference`、`decision`、`progress`，不读取 Bot 工作区文件。[docs/memory.md](../memory.md) 是 Bot 工作区里的 Markdown。两套没有合并。

**【待确认】** 用户看到的「Core Agent 记得我」对应哪一套，待确认。能力与工具作为记忆类型，在 `TYPES` 里没有。能力目录是另一个模块。

## Goal

**【1.0 要求】** 产品概念：用户交给 Core Agent 的长期目标。它是一等对象，不埋进普通聊天。1.0 的核心场景是用户说「帮我长期负责某件事情。」

**【当前代码实现（已核对）】** `commercial/core-agent.mjs` 有 goal 行，带标题、描述、成功标准、状态、优先级和截止日期。状态只随用户动作变化。模型回复不能把目标标成完成。一个目标下面有里程碑和任务。

**【未决问题】** Goal 与 Project、Task、Thread 的边界没有决定。代码里项目范围的记忆用 `scope: "project"`，并把 `scopeRef` 指到 goal id。这是实现里的挂法，不是已经拍板的数据模型。

## Task

**【1.0 要求】** 产品概念：为了推进一个目标而执行的一步或一组工作。它有可检查的完成条件。新建时先待派发。进程退出、工具成功、证据存在和验收完成不是同一个「完成」。

**【当前代码实现（已核对）】** 商业任务在 `commercial/core-agent.mjs`，状态包括 ready 等计划态，以及 running、waiting_approval 等。可选 `criteria` 放在自然语言 `doneWhen` 旁边。只读 `acceptance` 不是任务状态。

**【当前代码实现（已核对）】** `WireTask` 是另一套：Bot 的一段对话。它也叫 task。两个 task 不是同一个类型。

**【未决问题】** 产品上的任务最终对齐哪一个类型，还没有答案。

## Skill

**【长期愿景】【DEFERRED】** 产品概念：Core Agent 可以扩展的一种能力。发现和评估新 Skill 属于成长机制，不自动进入 1.0。

**【已确认决策】【CONFIRMED】** 能力增长不扩大权限。新的 Skill 默认仍留在现有授权里。

**【当前代码实现（已核对）】** `commercial/capability-registry.mjs` 把已启用的技能收成 `skill:<name>`，动作为 `run`，执行器是 runtime。桌面未配对时可用性可以是 offline。自带引擎名字会被清掉。harness 另有技能文件和审批文档里的技能编写。那是 Bot 技能，不是「修改灵启途核心代码」。

## MCP

**【当前代码实现（已核对）】** 这个缩写在仓库里指两件不同的事。

- [docs/mcp-server.md](../mcp-server.md) 描述桌面应用自带的本地 stdio MCP 服务。文档写 v1 不能批准、不能记权限、不能删除、不能改凭据、不能控制电脑或 VM。
- `commercial/capability-registry.mjs` 里的 `mcp:<name>` 是商业能力目录中的工具清单，可以标成 cloud 或 local。

**【调查事实/待验证线索】** #71 正文写公司任务的桌面回合只能看到 `config.json` 里的 `mcpServers`，并且那次没有修。本次没有另做实验。这项限制是否仍在，待核实。

## Agent Identity

**【已确认决策】【CONFIRMED】** 产品概念：Core Agent 长期是同一个人面对的同一个身份。任务结束、对话换了，身份仍在。用户拥有这份身份以及挂在它上面的记忆、配置和任务数据。

**【当前代码实现（已核对）】** 代码用 core agent 行的 `id`、`ownerUserId`、`displayName`、`createdAt` 表示商业身份。导出包 schemaVersion 2 含有 `identity`。记忆和目标通过 `coreAgentId` 挂上去。

**【待确认】** 这份 id 和 Bot 的 id、Thread 的 id 在产品上是否允许被用户看成同一个人，待确认。

## Execution

**【已确认决策】【CONFIRMED】** 产品概念：Runtime 和工具实际做了事。模型说出「做完了」不是执行。调度进程不编造证据。

**【当前代码实现（已核对）】** `commercial/orchestration.mjs` 把任务派到现有 Runtime。证据由已配对桌面或 runtime tool host 写入。`commercial/desktop-evidence.mjs` 回写次数、工具行和清洗后的相对路径，不编造文件正文或命令结果。`server/core-dispatch.ts` 的执行内容来自调用方传入的 `execute` 函数。

**【当前代码实现（已核对）】** 文件头同时写「次数仍决定完成」。那是另一条完成路径，不是本词条把次数定义成执行已经验收。见执行标准。

## Verification

**【1.0 要求】** 产品概念：按客观条件判断结果是否成立。判断要用证据。进程退出、工具调用成功、证据存在，各自都不是验收完成。

**【当前代码实现（已核对）】** `commercial/task-acceptance.mjs` 对版本化条件做只读计算。没有结构化条件时 `outcome` 是 `no_criteria`。文件、命令、外部重读和人工确认分别判断。`config.passed` 一类自报通过会被忽略。计算结果不写进任务状态。

**【待确认】** `rememberVerifiedResult` 在任务状态已经是 completed 时，可以根据次数写「执行证据已核对」。这和上面的验收计算用了不同的「核对」。哪一个对用户叫验收，待确认。

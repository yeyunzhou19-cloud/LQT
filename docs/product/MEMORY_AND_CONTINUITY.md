# 长期记忆与连续身份

记忆在本档案里不是聊天日志数据库。聊天记录可以是来源之一。长期记忆是 Core Agent 继续理解用户和目标时使用的、可纠正的记录。

连续身份是另一件事：同一个人面对的是同一个 Core Agent。记忆可以帮助身份连续，但一份聊天导出本身不是身份。

## 要研究和要在 1.0 覆盖的内容

**【1.0 要求】** 至少研究和写清下面这些。研究写清了，不等于每一项都已经在 1.0 的代码里做完。1.0 要求它们有明确的产品位置：要么有可验收的行为，要么仍登记为未决，而不能假装聊天记录已经够用。

| 种类 | 1.0 要求它回答的问题 |
| --- | --- |
| 用户事实记忆 | 关于这个人的事实从哪句话来，过期了怎么办。 |
| 偏好记忆 | 用户怎样喜欢被对待、被汇报、被打扰。 |
| 目标与任务记忆 | 长期目标及其进展是否在任务结束之后还在。 |
| 执行经验记忆 | 哪一次执行留下了什么证据，失败是否被记成失败。 |
| 能力与工具记忆 | Agent 知道自己能用什么。这份目录不扩大权限。 |
| 来源、置信度、更新时间 | 每条记忆都能回答谁说的、有多确定、何时更新。 |
| 冲突处理 | 两条相反的内容不能同时当事实。 |
| 用户查看、编辑、导出、删除 | 用户能管理自己的记忆，不依赖模型愿意忘记。 |

**【长期愿景】【DEFERRED】** 在这些种类之上，Core Agent 持续理解用户，并复盘错误。复盘如果进行，它是成长里的记忆积累，不是自行修改核心代码。这套成长不自动进入 1.0。

**【已确认决策】【CONFIRMED】** 任务结束不应丢掉该任务所在的上下文。新的对话不应让用户觉得 Core Agent 是第一次见面。

## 当前代码里的用户级记忆

**【当前代码实现（已核对）】** `commercial/memory.mjs` 的文件头写明：记忆行在公司云账号的付款快照里，挂在该账号的 core agent 上。项目事实留在对应 goal。它不读取、不合并 Bot 工作区文件。密钥被拒绝并且不存储。

**【当前代码实现（已核对）】** 类型集合是 `fact`、`preference`、`decision`、`progress`。来源集合是 `user`、`inference`、`pending`。范围是 `user` 与 `project`。置信度映射包括 stated、inferred、unconfirmed、verified。行上有 `createdAt` 与 `updatedAt`。

**【当前代码实现（已核对）】** 冲突：同一范围、同一类型下，两条都处于可用状态且文本互为直接否定时，不能同时当事实。视图可以带 `blocked`、`conflict` 和 `conflictWith`。过期：`validUntil` 早于或等于当前时间的行不当事实。纠正：内容变化时，先前文本进入 history，并标成 invalid。

**【当前代码实现（已核对）】** 路由在 `/api/core-agent/memories`。GET 列出记忆。GET `/usable` 只列出仍可用的。POST 可以创建。对单条的 POST 动作包括 delete、disable、enable、edit。导出走 `memoriesForExport`，由 `commercial/core-export.mjs` 放进 schemaVersion 2 的 `memories`。导出会丢掉密钥形态的内容和来源。过期、停用和不再当事实的状态会被标明。

**【当前代码实现（已核对）】** `memoryContext` 最多取 40 条可用记忆，范围是用户级，或 `scopeRef` 等于当前 goal 的项目级。普通 `POST /api/chat` 使用空 goal 范围，只把该账户当前可用的用户级记忆临时拼进模型请求；这些记忆不作为新指令，也不写入聊天消息记录。新 conversationId 不需要新建 Core Agent。目标任务型 hosted converse 继续按 task 的 goalId 召回用户级和该 goal 的项目级记忆。`rememberVerifiedResult` 在任务已经 `completed` 时写一条项目 progress。文案来自证据的 `summary`（read 或 delete）或次数（工具、命令、变更文件）。没有这些材料就不写。模型正文不是它的来源。目标下未取消、未归档的任务都处于 completed 且存在 `issuedBy === "runtime"` 并且 `verified === true` 的派发时，它再写一条关于目标的 progress。

**【待确认】** 结构化验收不把调用次数当成条件通过。`rememberVerifiedResult` 却可以把次数写成「执行证据已核对」。两条路径同时在 `471f0a6d`。用户看到的「已核对」指哪一条，待确认。

**【当前代码实现（已核对）】** `TYPES` 没有单独的能力类型或工具类型。能力清单在 `commercial/capability-registry.mjs`，那是调度用的目录，不是 `coreMemories` 里的一种记忆。因此「能力与工具记忆」作为记忆种类，本次不能说已经实现。目录本身是在场的。

## 记忆种类对照表

| 种类或横切要求 | 当前代码里的位置 | 状态与边界 |
| --- | --- | --- |
| 用户事实记忆 | `coreMemories` 的 `fact`，用户或项目范围 | 已有存储、来源、置信度、纠正、过期、冲突、管理和导出；普通新对话只召回用户范围。 |
| 偏好记忆 | `coreMemories` 的 `preference` | 已有同上行为；纠正后的内容可进入同一 Core Agent 的新 hosted 对话。 |
| 目标与任务记忆 | `goals`、`milestones`、`coreTasks`，以及项目范围的 `decision`／`progress` | 目标与任务本体已有独立存储；任务或目标完成后对应项目记忆不删除。不能据此宣称所有 Thread 共享目标上下文。 |
| 执行经验记忆 | 项目范围的 `progress`，来源可为内部 `verified` | 已有由已完成任务和证据写 progress 的窄路径；失败经验的粒度仍未决，次数型「已核对」不表示结构化验收通过。 |
| 能力与工具记忆 | `commercial/capability-registry.mjs` | 只有调度能力目录在场，不是长期记忆类型；作为记忆的研究项仍未完成，目录不扩大权限。 |
| 来源、置信度、更新时间 | `sourceType`、`sourceRef`、`confidence`、`createdAt`、`updatedAt` | 已有字段和路由校验；用户路由不能伪造 `verified`。 |
| 冲突、过期、纠正 | `govern`、`validUntil`、`history` | 已有直接否定冲突、到期排除和旧文本 invalid 历史；无日期的信息变旧仍未决。 |
| 查看、编辑、导出、删除 | `/api/core-agent/memories`、`commercial/core-export.mjs` | 已有账户隔离的管理与导出；密钥形态内容拒绝写入，导出再次过滤。 |
| Bot Markdown 记忆 | `MEMORY.md`、`memory/` 主题文件，见 [docs/memory.md](../memory.md) | 独立系统，商业层拒绝直接提升为全局事实；是否并入仍未决。 |

## 当前代码里的 Bot 记忆

**【当前代码实现（已核对）】** [docs/memory.md](../memory.md) 描述另一套记忆：Bot 工作区中的 `MEMORY.md`、`memory/` 主题文件、归档和每日日志。文档写它们在运行 lingqitu 的那台电脑上，用户可以用编辑器打开。文档还写了装载预算、过期条目、召回和整理。

**【当前代码实现（已核对）】** `commercial/memory.mjs` 拒绝把 Bot 记忆收成全局事实。判断包括 `botId`、`memoryFile`、`aboutMe`，以及引用里出现 `MEMORY.md`。这是「不合并」的实现，不是「已经同步」的实现。

**【待确认】** 用户级长期记忆和 Bot Markdown 记忆，哪一套对应用户在 1.0 里看到的「Core Agent 记得我」，待确认。在有答案之前，文档和代码都应继续把它们当成两套。

## 连续身份

**【已确认决策】【CONFIRMED】** Core Agent 的身份是长期的。记忆和目标跟着这个身份，而不是跟着某一条 Thread 的存活。

**【当前代码实现（已核对）】** core agent、目标和用户级记忆都带 `ownerUserId`。记忆和目标还带 `coreAgentId`。删号保留由 `commercial/retention.mjs` 给行加上 `retainUntil`，活查询跳过这些行。保留长度使用 7 天的审计常量。

**【1.0 要求】** 用户能够查看、编辑、导出和删除自己的记忆。导出里的身份、目标和任务要能对上同一个 core agent。密钥不能出现在导出里。

**【当前代码实现（已核对）】** 查看、编辑、删除和导出的路由或函数如上。schemaVersion 2 导出任务的结构化 `criteria`、验收状态、状态语义和清洗后的证据，也导出派发的条件快照与服务器已规范化的桌面观察；模型正文、事件正文和凭证不导出。它能带走身份、目标、任务和这些已列明字段，但不能被说成完整本地备份。

**【调查事实/待验证线索】** #59 的标题是登录后可以导出主助理的身份、目标和任务记录。标题与 `core-export.mjs` 的存在相符。本次没有登录网页点击导出。

## 连续性还没有回答的问题

**【未决问题】** 不同 Thread 是否共享同一目标上下文。

**【未决问题】** 长期任务怎样处理过时信息。`validUntil` 提供了一种日期式过期。信息变旧但没有日期时怎么办，代码注释没有回答，本档案也不回答。

**【未决问题】** 执行经验要记到什么粒度，才既帮助下次执行，又不把一次工具成功写成整件任务已经验收。

**【1.0 要求】** 在这些未决问题有答案之前，实现可以保存已有类型的记忆，但不能宣称连续身份已经覆盖所有 Thread 和所有 Runtime。

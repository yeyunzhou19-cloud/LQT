# 灵启途产品档案

本目录是 2026-12-04 写入的产品档案。它记录已经核对过的仓库事实，以及任务简报里明确要求归档的决策、愿景、1.0 要求和未决问题。它不改产品方向，也不代替代码。

新的助手从仓库根目录的 [HANDOFF.md](../../HANDOFF.md) 开始读。工程现状和详细路线图在 [docs/engineering/](../engineering/)。

## 文档什么时候才改

一次开发结束时，只有实际发生变化的文档才更新。不要为了让文档看起来完整而重写。

- 产品方向变了，更新产品愿景和 [DECISION_LOG.md](DECISION_LOG.md)。
- 功能做完了，更新 PRD 里的实现状态。
- 架构变了，更新 [TECHNICAL_ARCHITECTURE.md](TECHNICAL_ARCHITECTURE.md)。
- 测试结果变了，更新 [工程状态](../engineering/ENGINEERING_STATUS_2026-12-04.md)。
- 开发任务做完了，更新 [路线图](../engineering/DEVELOPMENT_ROADMAP.md) 和讨论记录。

完整规则在 [HANDOFF.md](../../HANDOFF.md)。根目录 [AGENTS.md](../../AGENTS.md) 有给编码助手的短说明。

## 怎么读这些标签

每条判断前面都有标签。标签不同，就不能当成同一件事。

| 标签 | 含义 |
| --- | --- |
| 已确认决策 | 2026-12-04 任务简报明确写成已确认的产品决定。 |
| 长期愿景 | 以后可以研究或走向的方向。它不是本阶段的开发任务，除非某份 1.0 文档把它写进了要求。 |
| 1.0 要求 | 1.0 要达到的产品行为。它不表示代码已经做到。 |
| 当前代码实现（已核对） | 本次对照默认分支上的源码、已合并说明或现有文档后，能指到文件的行为。 |
| 调查事实/待验证线索 | 简报、PR 正文或一次检查留下的记录。它还没有被本次复核定性为缺陷或完成。 |
| 未决问题 | 明确还不能拍板的问题。 |
| 待确认 | 两边记载不一致，或本次无法判定哪一边成立。两边都保留。 |
| 待核实 | 有一条记载，但本次没有用仓库或实验把它核实。 |

决策另外只有一个状态：CONFIRMED（已决定）、PROPOSED（提出了，还没最终决定）、DEFERRED（推迟）、REJECTED（已拒绝）、SUPERSEDED（被后来的决定取代）。讨论意见不能写成最终决定。日志在 [DECISION_LOG.md](DECISION_LOG.md)。

## 这次对照的提交

**【当前代码实现（已核对）】** 2026-12-04 执行 `git fetch origin main` 之后，本地 `main` 与 `origin/main` 都是 `471f0a6d6f047afcb643115ae1c0a836579d4875`。该提交的说明是「算出每条验收条件的只读结果，并保留每次桌面观察 (#72)」，提交时间是 2026-12-01 20:35:57 +0800。`471f0a6d..origin/main` 的提交数是 0。默认分支在这次核对时没有走到该提交之后。

**【调查事实/待验证线索】** 任务简报把 `471f0a6d` 称作 2026-12-04 的参照提交。提交对象本身的作者日期是 2026-12-01，不是 2026-12-04。

**【已确认决策】【CONFIRMED】** `471f0a6d` 不是已经确认的可靠工程基线。它可以用来指认「档案对照的是哪一版源码」，不能用来宣布测试、运行时闭环或发布已经可信。

## 本目录文件

| 文件 | 内容 |
| --- | --- |
| [PRODUCT_VISION_AND_DECISIONS.md](PRODUCT_VISION_AND_DECISIONS.md) | 产品定义、与普通 Agent 产品的差别、长期愿景、已确认决策和已拒绝的做法。 |
| [PRD_1.0_AND_ROADMAP.md](PRD_1.0_AND_ROADMAP.md) | 1.0 六个模块、核心执行主线、核心验收场景、阶段大纲。详细路线图不在这里。 |
| [CORE_AGENT_DESIGN.md](CORE_AGENT_DESIGN.md) | Core Agent 的身份、决策、成长和职责。 |
| [MEMORY_AND_CONTINUITY.md](MEMORY_AND_CONTINUITY.md) | 长期记忆与连续身份。研究要求和已核对实现分开写。 |
| [AUTONOMY_AND_PERMISSION.md](AUTONOMY_AND_PERMISSION.md) | 自主等级、授权和安全边界。 |
| [EXECUTION_ACCEPTANCE_STANDARD.md](EXECUTION_ACCEPTANCE_STANDARD.md) | 真实执行、证据、验收和失败恢复。进程退出、工具调用成功、证据存在、验收完成彼此分开。 |
| [TECHNICAL_ARCHITECTURE.md](TECHNICAL_ARCHITECTURE.md) | 对照现有代码后的模块关系。身份、记忆、决策和执行不写成天生绑在某一个界面或某一个 Runtime 上。 |
| [UI_UX_DIRECTION.md](UI_UX_DIRECTION.md) | 界面与交互方向。 |
| [DISCUSSION_HISTORY.md](DISCUSSION_HISTORY.md) | 可以核对到的讨论与仍待处理的事项。 |
| [DECISION_LOG.md](DECISION_LOG.md) | 决策日志。每条有一个状态。日期只写能指出处的日期。 |
| [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) | 未决问题。本档案不替它们选答案。 |
| [GLOSSARY.md](GLOSSARY.md) | 产品概念和仓库实现的对照。 |

工程文档：

| 文件 | 内容 |
| --- | --- |
| [ENGINEERING_STATUS_2026-12-04.md](../engineering/ENGINEERING_STATUS_2026-12-04.md) | 工程状态、测试、调查记录、技术债和未完成工作。 |
| [DEVELOPMENT_ROADMAP.md](../engineering/DEVELOPMENT_ROADMAP.md) | 阶段 0 到 7 的任务、前提、验收、失败条件和交付物。 |

## 对外入口与其他实现文档

**【已确认决策】【CONFIRMED】** 2026-12-14 用户明确要求统一产品叙事：仓库根目录 [README.md](../../README.md) 是对外产品入口，以「Core Agent 长期负责一件事」介绍产品；[HANDOFF.md](../../HANDOFF.md) 是内部开发接手指引；[仓库地图](../REPOSITORY_MAP.md) 解释目录归属。这个决定统一的是文档职责和叙事层级，不改变任何 Runtime、数据模型或上线状态。

现有本地优先、多 Bot Harness 是实现基础，不再作为与 Core Agent 并列的另一套产品定义。功能完成度仍以本档案、当前源码和重新核对的工程记录为准。

以下文档继续描述各自实现层，不与对外产品定义争层级：

- [docs/memory.md](../memory.md)：Bot 工作区里的 Markdown 记忆。
- [docs/runtime-contract.md](../runtime-contract.md)：Bot 之间工作的 Runtime 合同。
- [docs/approval-levels.md](../approval-levels.md)：Bot 的审批等级。
- [docs/mcp-server.md](../mcp-server.md)：桌面应用自带的本地 MCP 服务。
- [docs/routine-schedules.md](../routine-schedules.md) 与 [docs/proactive-routines.md](../proactive-routines.md)：例行日程。
- [docs/decision-model.md](../decision-model.md)：房间里自动挑选回复 Bot 的决策模型。
- [docs/verification/README.md](../verification/README.md)：隔离夹具上的验证说明。

未合并的 [#49](https://github.com/yeyunzhou19-cloud/LQT/pull/49) 与 [#50](https://github.com/yeyunzhou19-cloud/LQT/pull/50) 仍是独立提案，不能自动当成当前对外口径，也不因本次文档整理而被合并。

## 本档案没有做的事

**【当前代码实现（已核对）】** 2026-12-04 初建档案时没有修改应用代码、测试、配置、部署、CI 或依赖版本，改动限于 `docs/product/`、`docs/engineering/`、`AGENTS.md` 和 `HANDOFF.md`。2026-12-14 叙事整理同样只改文档，范围是对外 README、HANDOFF、仓库地图和产品档案；没有重跑 `pnpm test` 或 `pnpm test:site`，没有把简报里的调查线索升级成已确认缺陷，也没有给未决的数据模型问题挑选答案。

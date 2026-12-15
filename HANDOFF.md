# 接手灵启途

新的 AI 从这份说明开始。然后再读下面列出的文档。不要从 PRD 反推一套新系统，也不要编造仓库里没有的历史。

## 当前任务与模型轮换（先读）

接手当前开发时，先读 [GitHub Issue #96：开发协调总入口](https://github.com/yeyunzhou19-cloud/LQT/issues/96) 的正文和最新相关评论，以及 [开发协调与模型接力规范](docs/engineering/DEVELOPMENT_COORDINATION.md)。先刷新远端 SHA、确认原执行者是否已释放写入权，继承已有任务编号和分支，不按模型另起任务。Issue 是动态状态和交接索引；现有实施手册仍是任务范围与验收要求来源。历史报告不代表当前状态。未确认授权或交接时只读，不修改代码。文档尚未合并时从 Issue 链接读取本整改分支的规范。

## 文档分工

- [README.md](README.md) 是对外产品入口，统一介绍「Core Agent 长期负责一件事」的产品定义，以及现有多 Bot、Harness、桌面和云能力在这一定义下的位置。
- 本文件是内部开发接手指引，规定阅读顺序、决策状态、调查纪律和文档维护方式，不承担对外功能清单。
- [仓库地图](docs/REPOSITORY_MAP.md) 只解释目录归属、正式程度和常用入口；模块关系与实现程度仍以源码和产品档案为准。
- `docs/engineering/ENGINEERING_STATUS_<日期>.md` 是对应日期和提交的历史快照，不是会自动更新的当前状态页。当前事实必须重新对照默认分支。

## 产品是什么

**【已确认决策】【CONFIRMED】** 灵启途是面向个人用户的通用 Agent。用户可以让自己的 Core Agent「长期负责某件事情」。Core Agent 理解目标，规划，在授权内选择工具和 Runtime，实际执行，用证据验收，并持续跟进。

它不是带有许多功能按钮的聊天客户端，不是编程 Agent，也不是让用户手工管理多个 Agent 的后台。这些窄定义是 **【REJECTED】**，原因在 [docs/product/DECISION_LOG.md](docs/product/DECISION_LOG.md) 的 R1 与 R2。

## 阅读顺序

1. 本文件。
2. [仓库地图](docs/REPOSITORY_MAP.md)，先确认目录归属和常用入口。
3. [docs/product/README.md](docs/product/README.md)，看标签和文档维护规则。
4. [docs/product/GLOSSARY.md](docs/product/GLOSSARY.md)。每个词都分开写产品概念和当前仓库里的实现。
5. [docs/product/PRODUCT_VISION_AND_DECISIONS.md](docs/product/PRODUCT_VISION_AND_DECISIONS.md) 和 [docs/product/DECISION_LOG.md](docs/product/DECISION_LOG.md)。
6. [docs/product/OPEN_QUESTIONS.md](docs/product/OPEN_QUESTIONS.md)。这里的问题不能单方面拍板。Goal、Project、Task、Thread 的划分就在其中。
7. [docs/product/PRD_1.0_AND_ROADMAP.md](docs/product/PRD_1.0_AND_ROADMAP.md)，然后按需要读 Core Agent、记忆、授权、执行标准、架构和界面文档。
8. [docs/engineering/ENGINEERING_STATUS_2026-12-04.md](docs/engineering/ENGINEERING_STATUS_2026-12-04.md)。它是「当时核对到的代码事实和未完成项」的历史快照。动手前要再对照当前仓库。提交 `471f0a6d` 不是可靠工程基线。
9. [docs/engineering/DEVELOPMENT_ROADMAP.md](docs/engineering/DEVELOPMENT_ROADMAP.md)。产品 PRD 只有阶段大纲，详细任务在这里。

## 决策状态

每条决策只有一个状态：CONFIRMED、PROPOSED、DEFERRED、REJECTED、SUPERSEDED。CONFIRMED 表示已经决定。PROPOSED 表示提出过，还没有最终决定。讨论意见不能写成最终决定。

主张另外用这些中文标签区分层次：已确认决策、长期愿景、1.0 要求、当前代码实现（已核对）、调查事实/待验证线索、未决问题。长期愿景、1.0 要求和当前实现不能混成一件事。待确认表示两边记载冲突或无法判定。待核实表示还没有用仓库或实验核对。

## 不能单方面决定的事

[docs/product/OPEN_QUESTIONS.md](docs/product/OPEN_QUESTIONS.md) 里的问题保持开放。尤其不要自己规定 Goal、Project、Task、Thread 的数据模型，不要自己规定失败怎样恢复，也不要自己规定何时主动跟进。

## 代码事实以仓库为准

工程状态文档记录的是 2026-12-04 对照 `471f0a6d` 的结果。默认分支如果已经前进，要同时写下简报里的参照提交和实际 HEAD，不能把旧提交悄悄当成当前 main。实现有没有做完，要重新打开当前代码核对。对不上的两边都留下，并标待确认。

现有代码先读懂，再考虑修改。增量发生在这个 LQT 仓库里。从零重写是 **【REJECTED】**。

调查线索不是已确认缺陷。全量测试里曾经记下的 59 个失败文件、Guest 回合停在 `EngineMemory.admit("process")`、第三次 `spawnCli` 没有发生、Nightly 失败后状态仍显示 running、证据回写得到 `no_criteria`，都还是待调查的记录。`pnpm test:site` 通过不表示真实 Runtime 端到端已经走过。

## 当前阶段纪律

在用户没有明确要求改代码之前，保持只读调查：不主动提交功能、代码、测试或部署，不自行进入 Stage C，不改已经要求的语义。Stage C 在仓库文档里的定义，2026-12-04 没有找到。

不把进程退出、工具调用成功、证据存在和验收完成混成一件事。

根目录 [AGENTS.md](AGENTS.md) 还有仓库原有的注释和验证规则。那些规则仍然有效。当前阶段纪律管的是「用户没有要求改代码时不要开始改」。注释规则管的是「已经在改代码时怎样写注释」。两件事都要遵守。

## 文档维护

一次开发结束时，只更新实际发生变化的文档。

- 产品方向变了，更新产品愿景和决策日志。
- 功能做完了，更新 PRD 的实现状态。
- 架构变了，更新技术架构。
- 测试结果变了，更新工程状态。
- 开发任务做完了，更新路线图和讨论记录。

不要为了让文档看起来完整而重写。不要发明日期、测试结果或完成度。

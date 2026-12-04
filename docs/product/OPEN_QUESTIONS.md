# 未决问题

本文件只登记还没有答案的问题。每一条都是未决问题。本档案不挑选答案，也不把某一边的现有代码写成最终数据模型。

尚未完成的工程、暂时搁置的调查和技术债不在这里假装已经解决。它们记在 [ENGINEERING_STATUS_2026-12-04.md](../engineering/ENGINEERING_STATUS_2026-12-04.md)。阶段任务记在 [DEVELOPMENT_ROADMAP.md](../engineering/DEVELOPMENT_ROADMAP.md)。

## 数据模型

**【未决问题】** Goal、Project、Task、Thread 应该怎样划分？

**【当前代码实现（已核对）】** 这个问题仍然开放。代码里已经同时存在几套名字，本次只记录它们在哪，不把它们合并成一个定义。商业层在 `commercial/core-agent.mjs` 使用 goal、milestone、task。Bot 线路类型 `WireBot` 在 `shared/wire.ts` 上带有 `threadId`，任务线路类型 `WireTask` 的注释写「一条任务等于一段有自己上下文、thread 和 provider session 的对话」。`docs/runtime-contract.md` 里的 Assignment 用另一套 root、parent、thread 关系描述 Bot 之间的工作。Project 在 `WireBot.projects` 里出现。商业记忆的 scope 使用 `user` 与 `project`，项目事实挂在 goal 上。这些名字如何对应，待确认，而且本条的产品划分仍然是未决问题。

**【未决问题】** 长期目标应该怎样拆成任务？谁有权拆，拆到什么粒度，拆完之后用户要确认到哪一层？

**【未决问题】** 失败的任务应该怎样恢复？恢复是重试同一条任务、另开一条任务，还是回到用户？自动重试的上限在哪里？

**【未决问题】** 不同 Thread 是否共享同一个目标上下文？一个 Thread 里的结论，能否被另一个 Thread 里的 Core Agent 直接使用？

**【未决问题】** 长期运行的任务应该怎样处理过时信息？过时的判断依据是时间、来源冲突，还是用户的新指示？

**【未决问题】** Agent 应该在什么条件下主动跟进？主动跟进和打扰用户的边界在哪里？

## 产品叙述

**【未决问题】** 根 README 的多 Bot 本地优先叙述、未合并 #49/#50 的国内云电脑阶段一叙述，以及 2026-12-04 简报里的通用 Core Agent 定义，对外以哪一套为主？详见 [PRODUCT_VISION_AND_DECISIONS.md](PRODUCT_VISION_AND_DECISIONS.md)。待确认。

**【未决问题】** 「先用 GPT」和 `commercial/company-catalog.mjs` 里的四个目录标识是什么关系？待确认。

**【未决问题】** 代码里的显示名「主助理」、类型名 core agent，和产品决策里的 Core Agent，是不是同一个对象？待确认。

**【未决问题】** 自主参照层 L1 感知、L2 建议、L3 执行、L4 委托，和代码里的审批模式 `ask` / `edits` / `auto` / `full`、风险 R0–R3，是否对应？本次没有在 `commercial/authorization.mjs` 里看到 L1–L4 这四个名字。对应关系是未决问题。

## 工程调查仍未闭合

下面这些来自 2026-12-04 简报。它们是调查事实或待验证线索，同时因为原因尚未查清，也登记为未决问题。它们不是已确认缺陷。

**【未决问题】** 某次全量测试曾有 59 个失败测试文件。这些失败分属哪一类，本次没有重新分类。

**【未决问题】** 某次 Guest 回合停在 `EngineMemory.admit("process")` 持续返回 wait，没有进入 `spawnCli`，也没有出现第三次 `spawnCli`。`idle()`、`othersBusy()`、`free()`、`floor()` 的返回值，以及 held 与 need 的组成，仍待只读调查。其他回合能够启动，并不能说明这次等待的原因已经找到。

**【未决问题】** 某次 Nightly 进程失败之后，持久化的例行状态仍显示 running。这个一致性问题还没有被刻画。本次只读核对没有复现它，也没有把它定性。

**【未决问题】** 公开安装包版本在简报和仓库官网 HTML 里记为 0.1.151，`package.json` 在同一提交上是 0.1.152。哪一个是用户实际下载到的版本，本次没有下载安装包，不知道。

**【未决问题】** 仓库在 2026-12-01 05:56 是否为私有、之后由谁改成公开，本次不能从 git 提交里证实。2026-12-04 GitHub API 读到的可见性是 public。

## 验收与记忆之间尚未对齐的点

**【未决问题】** `commercial/task-acceptance.mjs` 写明路径、工具 `ok` 和调用次数不是结构化条件的证据。`commercial/memory.mjs` 的 `rememberVerifiedResult` 在任务状态已经是 `completed` 时，会根据次数或 `summary` 写入一条项目进度记忆，文案可以是「执行证据已核对」。这两条路径是否应该共用同一套「已核对」含义，待确认。详见 [EXECUTION_ACCEPTANCE_STANDARD.md](EXECUTION_ACCEPTANCE_STANDARD.md) 与 [MEMORY_AND_CONTINUITY.md](MEMORY_AND_CONTINUITY.md)。

**【未决问题】** 导出包 schemaVersion 2 和七日备份的字段名单没有带上 `criteria` 与桌面观察。活数据里已经有这些字段。正式发布前要不要补、怎样兼容旧导出，#72 正文把它写成必须补的兼容缺口。产品上何时补，本档案不排期。

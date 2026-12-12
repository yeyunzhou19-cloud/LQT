# 灵启途工程开发路线图

> 对照：开发背景与范围确认（产品）、阶段验收文档（发布节奏）、现有 `server/runtime`、`commercial/orchestration`、`memory`、Planner/Executor、`desktopBridge`、工具宿主。
>
> 本文件是**按依赖顺序**的实施索引。阶段 1 形成可演示主链；后续每阶段均须通过该阶段验收，**不得把「接口存在」记为「能力完成」**。

## 阶段 0｜工程基线与冻结（约 3～5 天，可与其他阶段搭接准备）

| 项 | 内容 |
|----|------|
| 目标 | 统一术语、执行入口与验证环境，避免多主入口漂移。 |
| 实现 | 冻结主链：Core Agent → Runtime → 工具宿主 → 证据回写；`agent-swarm` 为受控 Worker，默认 `off`；文档示例指向单一生产入口（或显式列出唯一替代入口）。 |
| 工程 | 确认 Node ≥24、`pnpm`、SQLite 路径与备份；CI 跑 `typecheck`、runtime、orchestration、desktop compile cache、工具注册/权限、MCP 生命周期等**有代表性的** Vitest。 |
| 验收 | 干净环境按 `package.json` 脚本可构建；核心测试绿；术语表与 PRD/HANDOFF 一致。 |

**依赖**：产品已确认「工具供 Agent 调用」，非聊天按钮集合。

## 阶段 1｜真实单任务执行环（约 1～2 周）

| 项 | 内容 |
|----|------|
| 目标 | 一条用户指令真正改变本机文件，并有可复查证据。 |
| 实现 | ① Core Agent 每次任务派发写入 assignment；② 经 `CoreDispatchBridge` 进生产 Runtime + `executeAssignment`；③ 文件/命令类工具可配置、有权限；④ 结果经 `recordAssignmentEvidence` 或 IPC 回写 dispatch；⑤ 桌面展示「已派发 / 执行中 / 已验收 / 阻塞」。 |
| 边界 | 不依赖会话内 `runPrompt` 作为唯一完成路径；工具失败不得写成任务完成；Runtime `completed` 与商业验收之间规则写进代码与本文档附录。 |
| 验收 | 指定目录创建文件任务：产物存在、Runtime 事件与 dispatch 一致、重复派发幂等；杀进程恢复后状态不伪造成已完成。 |

**依赖**：阶段 0 主链冻结。  
**阻塞点**：商业编排若只在 `recordAssignmentEvidence` 空实现，则本阶段**不得验收通过**。

## 阶段 2｜状态语义、证据与恢复（约 2～3 周，可与阶段 1 部分并行设计）

| 项 | 内容 |
|----|------|
| 目标 | 任务状态 = 可解释执行状态 + 客观证据；失败可恢复且不重复副作用。 |
| 实现 | 统一 task / dispatch / Runtime assignment / 进程退出 的状态映射；写入前确认、日志、产物清单；断点与崩溃恢复；失败分类（权限、工具缺失、校验失败、用户拒绝）。 |
| 验收 | 文档化状态机；至少覆盖成功、工具失败、取消、审批拒绝、重启后重放五类用例；与 MEMORY 中「完成判据」风险关闭。 |

**依赖**：阶段 1 已有真实执行样本，避免空对空设计状态机。

## 阶段 3｜Core Agent 目标计划与任务拆解（约 2～4 周）

| 项 | 内容 |
|----|------|
| 目标 | 从「派发已有任务」到「规划并执行有向任务图」。 |
| 实现 | Goal / Project / Task 边界按 HANDOFF；Task decomposition 进 Runtime assignment/dependency；Core Agent 决定拆解与验收条件；UI 可见计划与当前步骤。 |
| 验收 | 含依赖的多步骤目标：顺序正确、子失败可阻塞父级、用户可改计划；不只调通 `decomposeGoal` 孤函数。 |

**依赖**：阶段 2 状态语义稳定。

## 阶段 4｜记忆与跨对话连续身份（约 2～3 周，可与阶段 3 并行）

| 项 | 内容 |
|----|------|
| 目标 | Core Agent 使用 `commercial/memory` 作为助理身份与索引；已验证执行结果按既有 sourceType 写入。 |
| 实现 | 项目上下文、身份恢复、记忆质量门；Bot Markdown 不并行成为第二助理大脑；数据访问边界与 HANDOFF 1.6 对齐。 |
| 验收 | 新会话能恢复同一 Core Agent 的项目意图与未完成任务索引；写入有来源且可跳过无意义样本。 |

**依赖**：阶段 1 的「已验证」语义至少局部可用；与阶段 3 并行时冻结记忆 API。

## 阶段 5｜授权内自主决定与审计（约 2～3 周）

| 项 | 内容 |
|----|------|
| 目标 | 在明确授权范围内决定执行顺序、重试、有限修复与方案选择。 |
| 实现 | 复用 `permissions` 与自主分类规则；Scope、升级条件、撤销进 UI/事件；禁止把「自动跑完」当作「业务完成」。 |
| 验收 | 低危授权内操作与出域升级用例；撤销路径可用；审计可回放决策依据。 |

**依赖**：阶段 2～4；不得早于可靠证据与记忆。

## 阶段 6｜阻塞、提问与持续跟进（约 1～3 周）

| 项 | 内容 |
|----|------|
| 目标 | 跨失败与多轮交互持续推进同一目标。 |
| 实现 | 阻塞分类、最小提问、按需追问、挂起/恢复与 Runtime 对齐；关注 `blocked`、`waiting_approval` 等已有枚举的实际使用。 |
| 验收 | 权限拒绝、工具失败、用户改条件后原目标可继续；重复操作有节流。 |

**依赖**：阶段 5 的授权与状态恢复。

## 阶段 7｜真实场景产品验收（阶段 0 定义用例，全程执行，末期收口）

| 项 | 内容 |
|----|------|
| 用例 A | 新建项目，用一次长指令生成真正可用网站。 |
| 用例 B | 项目持续开发、多轮修改后仍可继续使用。 |
| 用例 C | 用户描述长期目标，Core Agent 规划、执行、受阻、提问、恢复，直至有证据的完成或明确终止。 |

**完成判据**：用户使用结果与审计证据同时成立，而非测试脚本自报成功。

## 可并行总览

```text
阶段0 基线 ──► 阶段1 执行环 ──► 阶段2 状态/恢复 ──► 阶段3 计划 ──► 阶段5 自主 ──► 阶段6 跟进
                    │                    │              │
                    └──── 记忆 API ──────┴──► 阶段4 记忆 ─┘
阶段7 场景验收：用例早定义，随阶段回归，末期产品收口
```

## 明确不做的顺序

1. 不以「接入更多聊天入口」替代 Core Agent 负责目标。
2. 不以扩大定时自动任务表替代授权内自主执行。
3. 不在阶段 1 未过时宣称桌面通用 Agent 完成。
4. `agent-swarm` 默认关闭；开启须满足 HANDOFF 可回滚边界。

## 2026-12-13 基线分类与单任务实施记录

- 对照提交：`b1d111fb9b3a1f9d62c8d77a608a5b9510e50d2a`。Node `24.24.0`、pnpm `10.33.0`；全量 Vitest 未形成最终汇总，完整 typecheck 受 2.5 GB 堆 OOM 限制，均不能记为通过。`test:site` 为 203 通过、1 跳过（PostgreSQL 不可达）；聚焦 runtime/orchestration 为 136 通过；broker 有 1 个安装令牌 sha256 固定值失败；Electron 有既有文案/AppImage 顺序差异及无 X Server 环境失败，Guest 等待与 Nightly 状态旧线索尚未复现关闭。这些失败不混入本阶段修复。
- 已接通一条真实命令执行环：Core Agent 派发写 assignment，Runtime/工具宿主实际运行 Node 子进程，`exitCode` 与有界 `stdout` 经 dispatch 证据回写，按 `command_execution` 条件验收后再写 verified 记忆。带结构化条件的任务不再因工具次数直接完成；无结构化条件旧路径暂时保留，阶段 2 仍须统一状态语义。
- 重跑：`pnpm test:site`、`pnpm exec vitest run server/core-dispatch.test.ts server/runtime/store.test.ts server/desktop-runtime-turns.test.ts server/runtime/runtime.test.ts server/runtime/scenarios.test.ts`、`node --test --test-name-pattern='stage 1' commercial/orchestration.test.mjs`。一次记录：dispatch `3fbdae08-6df4-48c5-821f-fe247e2caf2c`，Runtime assignment `5bc42ddd-f221-4f6c-a35f-61d4c2a75c2f`，criteria revision `1`，命令 `exitCode=0`、`stdout=stage-1-command-ok`，验收 `completed`，memory `aef7944a-29d8-4d67-8cdf-1d3d6a05d0b4`。这是隔离 fixture 的单任务记录，不代表阶段 2—7 或 1.0 产品链完成。

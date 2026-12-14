# 灵启途 LQT｜后续开发执行与 AI 交接手册

日期：2026-12-15
性质：实施清单，不是完成证明；沿用现有产品定义及工程路线图，不替代 AGENTS.md、产品决策或权限规则。
调查基线：main@2aed29dc8f2115675d32327e244d57192383156a
关联：[阶段0调查](../audits/phase-0-investigation-20261214.md)、[工程路线图](DEVELOPMENT_ROADMAP.md)、[产品路线图](../product/PRD_1.0_AND_ROADMAP.md)、[记忆要求](../product/MEMORY_AND_CONTINUITY.md)、[未决事项](../product/OPEN_QUESTIONS.md)。

## 0. 给接手 AI 的总指令
按本文依赖顺序执行，不只输出建议。每次开始先读取 AGENTS.md、HANDOFF.md、上述文档及相关源码，刷新 main、目标 PR、分支 SHA、CI 状态；不要把历史快照当作当前事实。检查完整 tracked tree、锁文件、运行时、磁盘及工具权限。建立隔离工作树，保留已有用户改动。优先复用仓库实现，禁止另建平行 Runtime、记忆系统或商业任务系统。已有阶段1—7代码只说明存在实现，不等于产品验收。没有阶段0验收不得扩大功能开发；后续阶段以复核、补缺和集成为主。
按实际仓库脚本及锁文件运行测试；不得虚构命令结果、删除失败测试、降低断言、跳过安全检查、扩大授权、用 mock 代替真实验收、上传凭证或用户数据。未经 owner 授权不合并、不部署、不删除历史分支、不改变计费/支付门控，不调用付费生产资源。真实环境试验使用授权的隔离测试账户、无害任务、成本上限和资源清理方案。没有权限则记录阻断，不声称完成。
每个任务独立分支/PR（已有 PR 优先继续原分支）；一个工作树同一时间只有一个写入者。跨任务改同一文件先协调。提交前看 diff、检查意外文件及凭证。每个 PR 写前后 SHA、变更理由、测试命令与原始结果、未验证项、回滚方案。主线仅在 owner 审阅后合并；合并后重跑受影响和全量门禁。
状态统一为 TODO / IN_PROGRESS / BLOCKED / REVIEW / VERIFIED；VERIFIED 必须有真实证据。任务编号保持稳定。禁止将“报告完成”“代码提交”“CI通过”“产品验收”混写。

## 1. 已有工作与唯一入口
| 对象 | 2026-12-15 核对事实 | 接手方式 |
|---|---|---|
| main | 2aed29dc | 每次重新核对 |
| PR #87 | open, d02f6fd7f5714d3e41b52964fdb699d8e955d932 | 继续原分支；时间戳已修，其他阻断未解决 |
| PR #88 | open, e29dccf9f585c1088a2692f27e3da79bc950b232 | Midnight 单行修复；CI待验证 |
| PR #89 | open，调查报告初始提交 24d8dc7 | 归档与本执行手册，不混入生产代码 |
| test/aliyun-ecs-stub | 交接记录 2568842，独立核对仅新增一个测试替身文件 | 先审后复用 |
| #84/#85/#86、fix/relay-ws-8.23.0 等 | 历史调查线 | 刷新后判断复用，禁止重复提交 |
阶段0调查报告中 Node 三点复现、24项云电脑失败计数、95个分支等是交接证据，尚未全部独立复核。

## 2. 阶段0：可信基线整改（严格按顺序）
### P0-01 固定证据与环境（先完成）
入口：docs/audits/phase-0-investigation-20261214.md，CI workflows，package.json。
- 获取 main/#84/#85/#86 对应 SHA 的 Actions run/job/annotation/log，建立平台、分片、文件、具体用例、失败签名、首次出现、重复情况、责任、证据链接、状态矩阵。权限403则保存错误及可用注解，明确缺口，向 owner 请求日志而非猜测。
- 完整源码对照 git ls-files、锁文件、companion、预览 fixture；禁止用残缺工作树判定产品缺陷。记录 Node/pnpm/OS/CPU/磁盘；用 CI 配置和实际日志核对版本。Node 三点结果只对样本有效。
- 固定报告、原始结果及 PR 关联。无需再重复已充分证明的调查；仅补缺。
验收：可从固定 SHA 复查每个失败；不能复现的标 BLOCKED；不把调查通过称为基线通过。

### P0-02 ECS 测试替身复用审查（依赖01）
入口：test/aliyun-ecs-stub:server/testing/aliyun-ecs-stub.ts；server/aliyun-computer.ts；commercial/aliyun-computer.mjs；account-computer-session；现有 ECS 单测。
- 核对分支 diff、许可证、RPC 参数和响应形状、签名、分页、状态、命令结果/错误、故障注入、资源归属；核对登录/额度替身是否真实覆盖服务端门控。
- 仅在测试中注入 localhost endpoint、隔离账户和临时状态，绝不新增生产绕过开关。验证无真实云请求、超时后清理、未授权账户拒绝、跨账号不共享实例。
- 给替身建立契约测试；与现有单测对照，复用原提交或最小 cherry-pick，避免重复实现。若缺口明确只补缺。
验收：正常/失败/并发/清理测试通过，产出复用决定和差异清单。

### P0-03 云电脑 Provider 统一（依赖02）
入口：server/index.ts、server/routes/config.ts、server/aliyun-computer.ts、commercial/aliyun-computer.mjs、cloud-backend、account-computer-session、cloud-computer-tools/files/background、routes/computer-frames、前端 SettingsModal/KeysPage。
- 先列全部消费方与现有契约：配置来源、账户/额度状态、创建、查询、启动、停止、删除、截图、文件、快照、错误分类、恢复。识别同名 boat alias 的不同语义，明确 production provider 为 Aliyun account computer。
- 复用现有适配器，建立单一 provider 边界/类型，配置写入、状态读取与执行选择同一来源；旧 Boat key 不得伪装成 Aliyun 配置完成。旧设置字段兼容策略先记录并审阅；不把云端 ECS 密钥放进客户端，不删除 Boat 历史模块，不擅自迁移或清理真实资源。
- 保证每账号一台的既有产品策略、账户隔离、购买/额度、凭证隔离、授权检查均不退化。生命周期操作幂等；错误、丢失响应、并发创建/删除、网络中断应有可解释状态与恢复路径；不静默换 provider。
- 最小纵向切片：配置/状态一致 → 测试账号创建/查找 → 启停 → 截图/文件 → 恢复/删除。每片单独验证后再扩展。
验收：同一账号配置与实际能力一致；未购/未配置/离线/跨账号请求正确拒绝；正常生命周期、并发幂等、故障恢复和资源清理有测试。真实 ECS 试验需单独授权；mock 不算真实云验收。

### P0-04 分离真实缺陷与测试契约漂移（依赖03）
- PR #88：复核单行 Midnight 修复，运行原 skin-overlay 测试和 Windows 视觉检查；不改原断言。
- KeysPage.dom：保留退役 box/vps 不出现的断言；将搜索/聚焦行为迁到仍受支持的 key；已核验保存与遮罩行为应使用真实存在且具有同等契约的 key，若契约不再存在则记录替代覆盖，不能只删断言。
- windows-desktop-path：分开验证本机配对/停止请求与 PAY 请求的允许来源、路径、方法及授权边界；不把任意相对路径放行。
- 云电脑旧 e2e：逐文件迁移到 ECS 替身，保留原生命周期/懒启动/慢启动/自动休眠/截图/文件/快照/恢复行为意图。boat-included、cloud-computer-lazy、cloud-computer-slow-start、cloud-computer-auto-sleep、hosted-desktop、cloud-home-server、index.test、cloud-home.test、SettingsModal.cloudPlan；实际路径及用例以 CI 矩阵为准。仅测试历史 Boat 模块的单元测试继续保留。
- 补齐阶段0其他 CI：根及 relay ws 分别核查依赖树、锁文件、生产审计；复用 #78 修复方向前先同步基线；broker token hash 另走对应 PR。Debian 安装升级检查权限/目录来源；Browser Driver 检查连接与安全保护真实失败；Windows CUA 核对下载版本和可信来源；safety-floor 在正常环境复现，绝不禁用保护。版本/签名核对官网、package.json、实际安装文件、校验值、发布记录；明确未签名状态。盘点分支与实验区只读，不删除。
验收：每个失败对应修复或有证据的未决事项；失败矩阵可追溯；全量门禁前不能标 VERIFIED。

### P0-05 PR #87 真实指定 Bot 执行闭环（依赖04；原分支）
入口：commercial/capability-registry.mjs、commercial/orchestration.mjs、server/core-dispatch.ts、server/desktop-runtime-turns.ts、server/drivers/lingqitu.ts、server/contracts.ts、server/runtime/、commercial/desktop-evidence.mjs、对应测试。先追踪现有 Bot store/manager 与 driver instance 的真实关系；driver supportsMultipleInstances:false 不等价于仅一个 Bot。
- 真实身份：从现有 Bot 注册表读取账户/桌面归属、真实 botId、启用状态及执行能力，区分模型驱动 instanceId。不要靠硬编码、昵称、匿名代理构造身份。保留现有非 Bot 派发兼容；畸形 bot: 引用明确失败。
- 清单：解决整份 inventory 覆盖导致 Skills/MCP 和其他 Bot 丢失；明确原有全量快照与增量更新语义、来源、版本、过期/移除、重连。不能简单永久 union 导致删除 Bot 复活。单账户多 Bot、多个配对设备、跨账号隔离必须测试。
- 派发：复用 runtime assignment，绑定 taskId、dispatch/assignment ID、目标 botId、执行位置、条件 revision。以当前有效指派为准；实际执行者不匹配、已删除/禁用/离线不得匿名降级；明确 blocked/failed 与恢复方式。
- 线程：说明 bot-work 与 bot-task 线程映射；使用现有 Bot 上下文隔离规则，防止串任务、串账号或串记忆。多个 watcher 不得重复执行；用现有持久化/幂等机制建立唯一领取与恢复，处理进程退出、重复轮询、重新派发、并发和陈旧事件；若需要新字段，先写兼容方案。
- 授权：匹配 capability、action、resource scope、有效期/撤销、当前 assignment；执行前重新校验；委派只收紧不放宽。不可用时报告原因，不用其他 Bot 绕过授权；高风险确认规则不变。
- 证据：真实执行端产生并绑定原 task/dispatch/assignment/bot/thread/revision；拒绝错误身份、跨账号、陈旧 revision、重复或未匹配证据。不得由调度者伪造工具结果。冻结 evidenceOk、completion.basis、acceptance.outcome 等既有完成语义；如果发现基础安全缺陷，单独提案并审阅，不悄悄改验收标准。
- 先补单测、双 Bot 双任务并发、清单保留与删除、撤销、设备断开、重复恢复、旧证据拒绝测试；再用正常环境运行两项新增 Vitest、原回归和 acceptance-1.0 场景 G。最后实际配对桌面，通过公司模型做无害多轮任务，输出隔离目录内的唯一标记文件，检查真实工具结果与原任务验收。两个 Bot 各自执行不同标记任务，复核日志/存储/界面一致。
验收：真实 Bot → 现有 Runtime → 公司模型 → 无害工具 → 原任务证据 → 当前 revision 客观验收；不能由 mock sendTurn 或手工 POST 计数证明。无结构化条件保持 no_criteria 和 verified=false，未通过则 PR 保持开放。

### P0-06 全量 CI 与真实环境基线验收（依赖05）
刷新整合候选 SHA，owner 审阅各独立 PR 后在隔离集成分支验证；不得自行合并 main。按照仓库现有 scripts/workflow 运行 frozen-lockfile install、lint、typecheck、build、test:site、Runtime/Vitest 全分片、broker、Electron、打包与安装升级、依赖审计及安全门禁；记录命令、环境、原始输出、跳过原因、退出码、CI run/job链接。Windows/macOS/Linux 按现有支持矩阵运行，不用单平台替代。
真实授权测试覆盖桌面配对、目标任务、双 Bot 隔离、云电脑生命周期、断网、模型超时、设备退出、授权撤销、重启恢复；记录实际运行身份、条件 revision、工具结果和验收。
交付可信基线报告：候选及最终 main SHA、完整矩阵、残余风险、回滚方式、发布包和签名状态。阻断性失败或关键验证缺失不得通过；非阻断例外由 owner 明确批准、带责任和期限，不得隐瞒。未解决时保持 BLOCKED。

## 3. 阶段1—7：1.0 核心开发（P0-06通过后）
本节是既有 roadmap 的实施补充，先检查 main 已合并阶段1—7实现，保留原有测试和契约。阶段1/2已有工作不能因为 #87 完成就直接宣布通过；阶段3—7同理。未决产品问题先记录选择、影响、兼容性，经 owner 决策，不另起一套架构。

### S1 单任务真实闭环复核
复用 commercial/orchestration、core-dispatch、server/runtime、task-acceptance、desktop-evidence。以用户给出的任务执行无害文件/命令，持久化 dispatch、条件快照、实际证据；重启后可读取并重算验收。人工完成与客观验收严格区分。验证失败、不完整证据、条件改版、取消、恢复，交付可复查真实执行记录。依赖 P0-06。

### S2 状态与恢复语义复核
复用 commercial/task-state.mjs、task-criteria、task-acceptance、core-export、现有 Runtime store。建立任务/派发/Runtime/进程/验收五层对照，统一前端显示和导出。处理无条件、部分完成、待复核、旧 revision、失败及重启。旧客户端兼容、导出脱敏、版本策略不得退化。交付状态转换与异常矩阵；不把 legacy_execution_counts 当 verified。依赖 S1。

### S3 Core Agent 目标理解与自主规划
复用 commercial/core-plan.mjs、core-agent.mjs、现有公司模型路由、goal/task/criteria API 与持久化。先复核现有显式 draft/编辑/接受/撤销机制；补齐从用户原话到模型生成结构化 proposal 的受控入口。模型输出 schema 校验、缺失/歧义时澄清、无效计划拒绝；计划可见、可编辑、拒绝、版本化。接受后沿用既有 postGoal，不重复建目标；任务依赖、里程碑、完成条件和能力需求可解释。自动拆分粒度与 Goal/Project/Thread 关系按 OPEN_QUESTIONS 处理。前端新增或完善计划查看/修改入口，用户确认前不执行外部副作用。
验收：至少三类长目标，原话→草案→用户修改→接受→可派发任务；重复提交幂等、跨账号拒绝、模型文本不能直接标完成。依赖 S2。

### S4 长期记忆和持续身份
复用 commercial/memory.mjs、memoryContext、现有 Core Agent identity、hosted converse/chat 及 core-export。核对用户事实/偏好/决策/进度和来源、置信度、有效期、范围；补齐任务前召回、结果后有依据的记忆更新、纠正/冲突/过期/删除/导出界面。记忆内容不能作为高权限指令；凭证不入记忆，跨账号/跨项目不得泄漏，Bot 工作区记忆保持现有边界，是否合并需决策。桌面重启、新 Thread、新登录后验证同一身份和纠正结果；目标结束保留合理历史，账户删除按策略执行。依赖 S3。

### S5 授权内自主决策与调度
复用 authorization、nod、capability-registry、orchestration 的 decide API 和现有 runtime。基于目标、计划依赖、当前能力可用性、预算、授权及证据选择下一步；先完善规则与可解释决定，再接模型建议，最终权限由确定性策略判定。权限撤销立即生效；读写分离，花钱/对外发送/删除保留明确确认，能力不可用进入阻塞，不自动改执行位置或扩大权限。支持暂停、取消、审批、审计和用户接管。验证低风险授权内完成、越权拒绝、撤销后的旧请求拒绝、不同 Bot 委派只收紧、跨位置授权。依赖 S4。

### S6 常驻运行、主动跟进、恢复
先阅读 server/routines.ts、docs/proactive-routines.md、commercial/notice.mjs、现有 follow-up/reconcile 接口和账户隔离机制。确定复用唤醒机制还是扩展商业账户调度入口，禁止再建第二套 Runtime。定义触发（用户授权的计划到期、任务状态变化、显式周期）、持久化下一次检查、幂等锁/租约、重启恢复、有限重试与退避、失败/阻塞解释、暂停和取消、成本上限；禁止忙轮询和无限重试。通知只描述已发生状态，不构成验收，不未经授权对外发送。离线时明确等待，恢复前重新核验授权及最新状态。
验收：授权的长期目标跨两个或以上触发周期持续跟进；中间失败、进程重启、断网、授权撤销后无重复副作用，状态与证据一致。依赖 S5。

### S7 1.0 产品化验收及多端协同
沿用 Electron 桌面 + 公司云账号 + 现有移动端基础，核实当前移动端实际实现再决定最小补缺，不能承诺未实现的同步。展示统一长期目标、计划、任务、Bot、执行位置、授权、证据、记忆、异常与主动通知；跨端一致、冲突可解释、账号隔离。云电脑支持人工接管与 Agent 权限隔离。完善登录、配对、未配置/未购状态、首次使用、取消和恢复，支付保持现有门控直到 owner 决定。核对安装包、版本、签名、升级与回滚。
以“帮我长期负责某件事情”为产品验收入口，使用隔离的无害实际办公场景：目标→可编辑计划→授权→两个专业 Bot 分工→真实工具→证据核验→记忆→下一周期主动跟进→用户暂停/撤销。实际产品 UI 录屏与脱敏日志、存储一致；端到端覆盖断网、模型超时、桌面退出、云电脑不可用、条件修改。依赖 S6。

## 4. 产品验证与发布准备（S7 后，不等于授权上线）
面向 OPC/创业者/小团队，先做真实需求访谈及有限试用；使用经同意的数据，记录任务成功率（结构化验收）、失败分类、人工干预、延迟、模型/云电脑实际成本、持续使用及用户反馈。不得编造用户、营收或付费证据。完善错误报告、隐私/导出/删除、账户隔离、发布说明和回滚演练。生产支付、公开发布与资源预算需 owner 单独确认。

## 5. 交接模板（每个任务结束必须填写）
- Task ID / 状态 / 执行者 / 日期
- 初始 main SHA / 当前分支 / PR / 最终 SHA
- 事实与根因（文件、行号、日志链接）
- 实际改动与复用决定；未改动范围
- 测试命令、环境、退出码、通过/失败/跳过及原始结果
- 真实验证与 mock 验证分别列出
- 风险、阻断、待 owner 决策、回滚方式
- 下一任务及依赖是否满足

每次交接在仓库保留记录，不能仅依赖对话。停止前推送完整且无敏感信息的改动，若部分未完成则明确标注；不得以占位源码覆盖正常文件。所有未决事项保留，未通过门禁不得越级进入下一阶段。

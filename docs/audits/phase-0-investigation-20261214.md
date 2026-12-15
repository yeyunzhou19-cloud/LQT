# 阶段 0 正式调查证据归档

日期：2026-12-14。审计基线：main@2aed29dc8f2115675d32327e244d57192383156a。
性质：调查交接与整改台账，不是验收通过证明。原调查由另一执行会话完成；以下复现结果为交接报告所载，未经本会话独立重跑。

## 失败归因与证据边界

| 对象 | 归因 | 整改责任线 | 验证状态 |
|---|---|---|---|
| 云电脑相关 24 项（报告计数） | Boat/阿里云迁移不完整及历史测试契约漂移 | Provider 配置与执行统一 | 文件级机制已调查，逐用例 CI 日志待补 |
| electron/skin-overlay.test.mjs | midnight 原生标题栏颜色与 CSS 不一致 | PR #88 | 源码独立核实，CI 待验证 |
| src/components/keys/KeysPage.dom.test.ts | 2 项依赖已退役 box key UI | 前端测试迁移 | 交接复现 |
| src/lib/windows-desktop-path.test.ts | 本机配对请求被错误纳入 PAY-only 断言 | 本机与 PAY 路由契约测试 | 交接复现 |
| server/safety-floor.e2e.test.ts | 沙箱启动超时，CI 根因未定 | 安全测试复现 | 未确认 |
| relay audit / 根 ws | 依赖风险，relay 修复线尚未覆盖根目录 | 独立依赖整改 | 最新生产依赖证据待核 |
| Debian 安装升级 | /opt/lingqitu 安全检查失败 | 安装升级 | 待日志 |
| Browser Driver | 连接失败、超时及安全保护触发 | 浏览器运行时 | 待逐案归因 |
| Windows CUA | 组件版本差异 | Windows 发布 | 待核实 |

云电脑调用链：交接报告指出 server/index.ts 与运行态模块使用 aliyun-computer.ts，而 server/routes/config.ts 仍使用 boat.ts，配置写入与状态读取不一致。历史引入点 ae62ebaa、ce4978a7、571576fd。保留 Boat 历史适配器；阿里云为当前生产实现，不能绕过购买额度或账户隔离。涉及文件：boat-included.e2e、cloud-computer-lazy.e2e、cloud-computer-slow-start.e2e、cloud-computer-auto-sleep.e2e、hosted-desktop.e2e、cloud-home-server、server/index.test.ts、server/cloud-home.test.ts、SettingsModal.cloudPlan.test.ts。最后两组具体失败名称及归因仍须日志核实，不将所有 24 项直接视为已证实。

Node 24.22.3、24.23.0、24.24.0：交接报告三点各 21 pass / 4 fail；仅排除被复现样本的小版本差异，不推及全部 CI。CI 实际 Node 版本待原始日志确认。原工作树不完整，交接复现改用固定 SHA 的完整 tarball；子进程启动延迟影响 safety-floor 与场景 G，不能据此排除其他根因。

## 远端工作与责任
- test/aliyun-ecs-stub：本会话核对领先 main 3 提交，仅新增 server/testing/aliyun-ecs-stub.ts；优先复用，尚未验收。
- fix/relay-ws-8.23.0：领先 1、落后 60，修改 relay/package.json 和 relay/pnpm-lock.yaml；根目录另查。
- fix/broker-token-hash-vector：领先 2，独立修复。
- PR #87：时间戳错误修复 d02f6fd；Bot 清单覆盖、实际身份、线程隔离、授权、证据及真实执行待验收。禁止匿名降级。
- PR #88：e29dccf，单一生产颜色修复，未运行完整测试。
- 95 分支及 PR #84/#85/#86 的交叉失败矩阵来自交接，完整分支清单与原始 CI 日志尚未归档。

## 执行顺序与验收门
1. 固定证据；补齐 main/#84/#85/#86 原始失败日志和具体用例矩阵。
2. 审查 ECS 替身（协议、额度、隔离、故障语义及测试），复用而非重写。
3. 统一生产 Provider 契约；区分生产缺陷和测试漂移；不删除历史 Boat 适配器，不降低断言或安全检查。
4. 完成 #87 真实 Bot 身份、任务隔离、授权与证据回传；冻结 evidenceOk 和任务完成语义。
5. 全量 CI、真实桌面/云电脑、安装签名与来源验证。未通过不得宣布阶段 0 完成。

本会话负责后续整改；所有合并需授权。此归档不代表任何未运行测试通过。

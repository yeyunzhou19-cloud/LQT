# 指定 Bot 在线模型执行验证

2026-12-15，在 Linux Cloud 隔离环境，对 PR #87 提交 `304414a001c6dbfa780569c0e854c9c9f964cdc5` 执行验证。结论为未通过。在线模型未成功返回结果，工具调用数为 0。

使用仓库 `launchVerificationServer` 创建临时 HOME 和数据目录，通过现有 `/api/instances/codex` 配置入口将 Codex 实例切换到真实可执行文件 `/opt/codex/bin/codex`。版本为 `codex-cli 0.172.0-alpha.2`。仅将已有登录凭证复制到临时目录，未加载个人会话或浏览器资料。凭证副本在退出时删除。

通过正常 `/api/bots` 创建两个 Bot，选择 `instanceId=codex`、`model=gpt-5.4`，关闭浏览器及电脑操作。请求通过 `/api/bots/:id/messages` 发送。两个 Bot 均有各自的 Bot ID、线程和产品保存的消息。

| Bot | Bot ID | Thread ID | 任务与结果 |
| --- | --- | --- | --- |
| Live Researcher | `f80df652-1af8-40ce-a1a1-1ba5ed7016be` | `a4d10c81-8ee1-4e6d-9c1d-03bb2b6c142e` | 请求使用 shell 计算 17×23。真实 app-server 进入 `gpt-5.4` 请求，网络报 `Network unreachable (os error 101)`。重试后手工中断。 |
| Live Reviewer | `a34694e3-d66c-4e59-abc2-1b9eb4bd7778` | `a2518208-d161-41b6-9660-a081c21921b4` | 请求执行 `printf acceptance-87` 并回报结果。传入当前环境出站代理后，真实供应商调用返回登录失效，产品显示 setup error。 |

首次隔离启动没有传入 Cloud 的网络代理。第二次通过私有临时启动器将当前环境的 HTTP(S) 代理及 CA 设置传入相同真实 CLI。该启动器只配置网络环境，未合成模型、工具或协议结果。

第二次请求的产品错误为 `Codex's ChatGPT sign-in has expired`，供应商说明 `Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.`。`codex login status` 显示 `Logged in using ChatGPT`，产品探针也报告 authenticated，但这不足以证明在线凭证可用。

配置切换前的测试模型列表包含 `gpt-fake-default` 和 `gpt-page-two`。两次实际请求均明确选用 `gpt-5.4`。真实 native 日志记录了该模型名，并提示缺少它的模型元数据。此次未获得可用在线模型目录，也未证明此账号支持该模型。

收尾检查中两个线程的 `busy` 均为 false。Researcher 的回合记录 `turnSucceeded=false`、`toolCalls=0`，Reviewer 的回合也记录 `turnSucceeded=false`、`toolCalls=0`。产品没有将这两个回合标记为成功。

本次只推进到桌面 Bot 的真实模型调用边界。Core Agent 的账户任务调度、桌面证据回传、验收状态更新、长期记忆及持续跟进没有得到真实成功执行证据。不得以本次记录把 Core Agent 任务标记为完成。

离线契约复核单独记录。桌面证据、Bot 注册表、任务验收相关 16 项 Node 测试通过。这些测试使用隔离测试数据，无法替代在线模型执行验收。

Runtime 调度及桌面任务桥接的 10 项 Vitest 测试通过，同样属于离线契约复核。

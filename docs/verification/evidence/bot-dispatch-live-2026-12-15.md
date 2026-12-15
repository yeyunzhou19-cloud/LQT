# 指定 Bot 在线模型执行验证

2026-12-15，在 Linux Cloud 隔离环境验证 PR #87。用户重新完成官方登录后，两个指定 Bot 已通过正常产品入口成功调用在线模型及 shell 工具。Core Agent 账户任务调度、证据回传及客观验收仍未形成真实成功闭环。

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

## 重新登录后的真实执行

用户本人完成官方 `codex login --device-auth` 后，创建新的隔离 HOME，复制最新凭证并配置当前 Cloud 出站代理。真实在线服务拒绝 `gpt-5.4`，说明该模型不支持此 ChatGPT 账号。随后通过 `/api/instances?fresh=1` 读取真实模型目录，采用目录默认 `gpt-6.3-astra`。

通过正常 `/api/bots` 创建两个 Bot，经 `/api/bots/:id/messages` 分别请求执行 `printf researcher-391` 和 `printf reviewer-verified`。两个 Bot 都使用真实 Codex app-server 和原生 shell 工具。产品保存的 `turnSucceeded=true`，回合结束后 `busy=false`。

完整的精简结果见 [实际工具结果](bot-dispatch-live-2026-12-15.json)，包括 Bot、线程、回合、工具 item ID、实际命令、独立工作目录、退出码、输出及模型用量。Researcher 使用一次工具。Reviewer 首次通过登录 shell 执行时出现隔离 PATH 中 `id` 不可用的 shell 初始化提示，命令仍返回退出码 0；模型随后用非登录 shell 再次执行，返回干净结果。因此 Reviewer 实际调用两次工具，归档保留了两次输出。

该成功记录覆盖两个独立 Bot 的真实模型与工具执行。当前账户任务观察器挂在 `LingqituDriver`，生产库存只注册同一个公司模型实例下的 Bot，执行也走该公司的 `createLingqituRuntime`。Codex Bot 的直接成功回合没有被关联到 Core Agent 账户任务，本次未人工补写账户任务或构造工具证据。公司模型密钥未配置，现有公司执行路径仍待真实环境验证。

核对当前进程环境时，`LINGQITU_LK666_KEY` 与 `LK666_API_KEY` 均未设置。未搜索用户私人文件取得公司模型凭证。

连接点位于 `server/index.ts` 对 `setLingqituDesktopBots` 的注册，`server/drivers/lingqitu.ts` 的 `botsForInstance`、`botTurn` 和 `startPairedDesktopRuntime`，以及 `server/desktop-runtime-turns.ts` 的 `syncDesktopRuntimeTurns`。`server/core-dispatch.ts` 的 `tightenHandoff` 明确拒绝 own-engine 类别，公司侧入口也声明个人引擎不属于商业执行选项。此次保持这些契约。完整账户闭环需要可用的公司模型受控环境，重新验证 Bot 库存归属、账户任务 dispatch、真实工具观察、自动 evidence 回传及 criteria 验收，再判断任务能否完成。

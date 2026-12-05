# LK666 与灵启途现有模型调用层：只读调查

调查日期以工作区时钟为准是 2026-12-05。本报告记录的是该时刻 `main` 的源码，并遵守用户在 2026-12-06 写下的产品判断。本报告不改产品方向，不改完成语义，也不宣布任何开发任务开工。

## 1. 调查范围、对照提交、只读声明

对照仓库是 `https://github.com/yeyunzhou19-cloud/LQT`。调查开始时本地 `main` 与 `origin/main` 一致。

- 完整 SHA：`b1d111fb9b3a1f9d62c8d77a608a5b9510e50d2a`
- 短哈希：`b1d111f`
- 该提交说明：归档灵启途的产品定义、1.0 要求和工程现状（#73），提交时间 2026-12-04 19:44:18 +0800

仓库 `package.json` 的 `version` 字段是 `0.1.152`。这个数字只描述仓库文件，本调查没有查看现网安装包。

本次只读。没有改代码、测试或既有产品文档。没有对 `api.lk888.ai`、`api.lk666.ai`、`yryo4114.lk666.ai` 或任何密钥发起请求。没有运行测试。文中凡是写「测试文件断言了某行为」的地方，依据是测试源码，不是本次运行结果。本次未运行的项一律标「本次未运行」或「待验证」。

先前调查笔记和 `docs/` 里的句子只用来定位。下面每一条结构结论都对照了 `b1d111f` 的源码。`471f0a6d` 不是本报告的基线。`docs/product/GLOSSARY.md` 自述的对照提交仍是 `471f0a6d`；本报告不把那份术语表当成当前代码的证明。术语表里「Core Agent 的 id 是 UUID」「商业任务和 Bot 的 WireTask 是两套 task」这两点，在 `b1d111f` 上仍然能从源码读出来。

本报告把两套系统分开写：

- 桌面 / 自托管 Harness：Electron 与 `server/` 的 Bot 回合、`server/runtime`、本地 routines、审批、用户自带的 Claude / Codex / Grok / ACP 引擎。
- 商业深圳 pay sidecar：`commercial/`。公司云模型、目标、任务、记忆、派发、只读验收都在这里。进程入口是 `commercial/pay/server.mjs` 的 `startPayServer`。

`op-5-5`、`hk-5-5`、`sn-5-5`、`fb-5-2` 在本仓库里是目录标识。`commercial/company-catalog.mjs` 把 `op-5-5` 的显示名写成 `OP-5.5`。本报告不把这些标识写成官方 Anthropic Claude Opus 5.5 或其他官方型号。

## 2. 对用户三项区分和五项渠道判断的源码印证

用户把 LK666 分成三层。当前源码支持这个分法，并且把「目录很大」和「灵启途已经接上」分开了。

### 2.1 模型供应能力

用户已核实：2026-11-16 公开目录有 197 个模型。本仓库没有保存那份 197 项目录，也没有同步程序去拉 `https://yryo4114.lk666.ai/api/pricing`。

灵启途生产入口实际允许用户点名的公司模型只有四个，定义在 `commercial/company-catalog.mjs` 第 4–8 行：`op-5-5`、`sn-5-5`、`fb-5-2`、`hk-5-5`。`commercial/capability-registry.mjs` 的 `companyHostedChat` 把这四个 id 放进能力 `company-hosted-chat` 的 `models` 字段。网页聊天 `handleDomesticChat` 对不在这四个 id 里的 `model` 直接 400，不会发上游请求。

因此：LK666 作为供应渠道「有一份大目录」是用户已核实的平台事实。灵启途代码「已经接入这 197 个模型」不成立。代码只登记了四个目录 id。

### 2.2 模型 API 能力

`commercial/lk666-chat.mjs` 按调用方给出的协议组包，能组出四种 HTTP 形状：

| 协议名 | 路径 | 代码里实际组了什么 |
| --- | --- | --- |
| `anthropic` | `POST /v1/messages` | 文本、图片 data URI、工具、`tool_choice`、`stream: true` |
| `openai` | `POST /v1/chat/completions` | 文本、图片、工具、`tool_choice`、`stream: true` |
| `openai_responses` | `POST /v1/responses` | `model` 加 `input`。回复解析不提取工具调用 |
| `gemini` | `POST /v1beta/models/{model}:generateContent` | 纯文本。非字符串内容会被丢掉 |

主机在 `commercial/lk666.mjs` 第 13–16 行写死为 `https://api.lk888.ai`，然后 `https://api.lk666.ai`。`lk666ChatOrigin` 只接受这两个 HTTPS 源，或回环地址。`chatEndpoint` 用 `url.pathname = pathname` 把路径设成 `/v1/...`，没有 `/api` 前缀。这和用户 2026-11-28 的实测一致：实调用主机是 `https://api.lk888.ai` 加 `/v1/...`。本仓库里没有把 `https://api.lk888.ai/api` 当成聊天主机。用户提到的 `skills.json` 里的 `/api` 前缀不在本仓库；本调查没有把它当成实调用主机。

协议不是按 id 前缀现算的。`lk666ImpliedProtocol`（`lk666-chat.mjs` 第 58–62 行）只做一件事：空模型名当成 `anthropic`；模型 id 落在一份写死的 `ANTHROPIC_MODELS` 集合里也当成 `anthropic`；其他合法 id 得到空协议，调用被拒绝，除非调用方另外传入 `protocol`。这份集合是精确 id（第 31–36 行），包括 `op-5-5` 等，不是「凡是 `op-` 开头」。文件头注释写「op / sn / hk / fb 前缀」，代码本身是 2026-11-16 那批 id 的白名单。一个新的 `op-*` id 不会自动走 Messages。

生产入口没有传入 `protocol`。检索 `commercial/` 与 `server/` 的调用点，`routeLk666Chat` 的生产调用方是：

- `commercial/pay/server.mjs` 的 `handleDomesticChat`、例程对话
- `commercial/hosted-converse.mjs` 的 `companyConverse`
- `commercial/lk666-desktop.mjs` 的 `domesticHarnessCall` 与 `domesticComputerAction`
- `commercial/us/server.mjs` 的 `completeWithLk666`（US 进程上的 `/api/chat` 备份）

这些调用都不带 `protocol`。因此网页聊天、托管任务对话、桌面 Harness、截图决策，实际只会走到 Anthropic `/v1/messages`，并且模型只是那四个目录 id，或自动路由的同一组。`openai`、`openai_responses`、`gemini` 的组包函数存在，测试文件 `commercial/lk666-chat.test.mjs` 用假 `fetch` 覆盖了它们。它们没有挂到上述生产入口。本次未运行这些测试。

用户 2026-11-28 的短请求仍然有效，本报告不改写：`deepseek-v4-flash` 的文本、工具、流式，以及 `op-5-5` 的文本、图片、流式和非强制工具调用，当时对 `https://api.lk888.ai` 返回 200。那些请求不是通过本仓库的桌面回合打出去的。`op-5-5` 强制 `tool_choice` 的 402、`op-5-5` 走 `/v1/chat/completions` 带工具的 402、`tt-5.4` 走 `/v1/responses` 带工具的 402、`POST /v1/computer-use` 的 404，也同样保持原判。本报告不把 Responses 协议写成已经证实。

代码对 402 的处理要单独看。`sendLk666Chat` 把任何非 2xx 都收成 `problem: "upstream"` 并带上状态码（约第 524 行）。`routeLk666Chat` 把 `upstream` 当成可换模型的失败，不是换主机的失败（`lk666-route.mjs` 第 30–32 行、第 129–137 行）。一次 402 会让自动路由离开当前模型，改试 `sn-5-5`、`fb-5-2`、`hk-5-5`。代码里没有余额接口，也没有「同一模型去掉强制 tool_choice 再试一次」的分支。

超时在 `sendLk666Chat` 里是 `AbortSignal.timeout(120_000)`（第 511 行）。没有并发上限。没有按模型记录能力矩阵的结构。

### 2.3 Agent 产品能力

源码把推理和执行拆开了，这和用户的架构决定一致。

- `domesticComputerAction`（`lk666-desktop.mjs` 第 150–170 行）把一张 jpeg data URI 和工具 `computer_action` 发给 `routeLk666Chat`，再从 `tool_use` 或文本 JSON 里取出动作对象。这个函数不点击、不打字。
- 桌面回合的工具执行在 `server/drivers/openai-chat.ts` 的回合循环里，经 `mountChatTools`（`server/drivers/chat-mcp-tools.ts`）挂上本机 MCP。`LingqituDriver` 把 `computerUse: true` 传给这个运行时（`lingqitu.ts` 第 175–179 行）。电脑动作是灵启途桌面侧的工具，不是 LK666 的接口。
- `commercial/us/server.mjs` 仍注册了 `POST /v1/computer-use`（约第 518 行），上游是 `https://api.openai.com/v1/responses`（第 62 行、第 352–357 行）。文件头写明商业客户端的默认模型调用不走这里。桌面 `LingqituDriver` 的模型调用只打深圳 `POST /api/cloud/harness`（`lingqitu.ts` 第 150–170 行）。LK666 路径的测试源码要求请求体里不出现 `/v1/computer-use`。这条 US 路由是另一套 OpenAI Responses 备份，不是 LK666，也不是本报告建议启用的接口。

模型返回 `tool_use` 之后，灵启途还要自己做工具注册、参数校验、权限、审批、执行和下一轮调用。桌面 `openai-chat` 回合循环做了其中的执行和回传。商业派发没有在生产进程里接上这个循环，见第 3.3 节。

### 2.4 五项渠道判断

本报告保持用户的原判，不升不降。

| 角色 | 用户判断 | 源码对照 |
| --- | --- | --- |
| 模型供应渠道 | 值得采用 | 已有专用路由和官方双主机。仓库只登记四个模型，不是 197 个 |
| 第一阶段主要渠道 | 有条件推荐 | 生产入口只走四个目录 id 的 Messages。稳定性、余额、并发、主备切换没有在本仓库里被证明 |
| 唯一模型来源 | 不推荐 | `server/drivers/builtIn.ts` 同时注册灵启途驱动和用户自带的 Claude、Codex、Grok、Cursor ACP 等。能力目录会丢掉自带引擎 |
| Agent 执行平台 | 不适合 | LK666 路径没有电脑操作专用接口。执行在桌面工具循环或尚未接上的派发执行器里 |
| 长期唯一供应商 | 暂不决定 | 代码写了备用源 `api.lk666.ai`，这次没有实测切换 |

用户要避免的事，源码也支持这个担心：再造一套模型供应系统，不会自动产生会选模型、会选 Bot、会持续做完目标的 Core Agent。选择逻辑今天不在 LK666 适配器里，也不在 `commercial/core-agent.mjs` 里。

## 3. 五个问题

### 3.1 现在的模型调用层是什么结构

这里有三条会碰到模型的路径。它们共用 `routeLk666Chat` 的只有商业进程内部。桌面驱动不持有公司密钥。

#### 路径 A：桌面 Bot 回合

入口是 `server/index.ts` 的 `beginTurn`（第 7527 行起；`startTurn` 在第 7526 行包了一层保存）。回合读取的是 Bot 自己的 `modelSelection`：

1. `registry.get(bot.modelSelection.instanceId)` 取出 `ProviderInstance`（约第 7621 行）。实例来自 `server/harness/registry.ts` 的 `ProviderRegistry`，驱动表是 `server/drivers/builtIn.ts` 的 `BUILT_IN_DRIVERS`。
2. `routeDirectTurn`（`server/turn-route.ts` 第 92 行）在同一引擎的目录里，可能把一句短的对话回合改到名字里带 haiku / flash / mini 等的模型。四个公司目录 id 和默认 id `lingqitu-us` 都不匹配这个快模型规则，所以这条规则不会在四个公司模型之间换车。
3. `threadModelFallback`（`server/thread-model.ts` 第 19–32 行）只在线程自己的模型引擎不可用或未登录时，退回该 Bot 的模型。这是可用性退让，不是按目标挑模型。

`LingqituDriver`（`server/drivers/lingqitu.ts`）是其中的一个 `driverKind: "lingqitu"`。它的 `create` 调用 `startPairedDesktopRuntime`，里面再调用 `createLingqituRuntime`。这个运行时做四件事：

- 模型目录：未付款时只有 `lingqitu-us`；`/api/board` 看到已付款或 `total > 0` 之后，目录加上 `COMPANY_CATALOG` 的四项（第 146–148 行）。
- 每次模型 HTTP 先向深圳要一张 pass（`createLingqituPasses`，打 `payOrigin` 的 `/api/cloud/tasks`）。`payOrigin` 在 live 配置下是 `https://vgyryo.com`（`shared/lingqitu-service.ts` 的 `LINGQITU_SITE_ORIGIN`）。US 源 `https://us.vgyryo.com` 记在同一个常量对象里，这个驱动的模型调用不用它。
- 真正的对话循环交给 `createOpenAIChatRuntime`。桌面以为自己在打 `${payOrigin}/v1/chat/completions`。`domesticFetch` 只放行以 `/chat/completions` 结尾的 URL，然后把原始 body 原样 `POST` 到 `${payOrigin}/api/cloud/harness`，并带上会话和 `x-lingqitu-pass`。
- `requestBody` 只有在 `companyCatalogId(model)` 非空时才带上 `model`。选的是 `lingqitu-us` 时，body 里没有 `model`，交给深圳自动路由。

`openai-chat.ts` 在 `requestBody` 之外自己补上 `tools`（约第 283–289 行），并解析 SSE 或整段 JSON。工具执行、截图回填、下一轮请求都在这个文件的回合循环里。图片外发前 `assertImageTransport` 要求远程端点是 HTTPS（`chat-images.ts` 第 22–27 行）。`https://vgyryo.com/v1` 满足这条。`imageInput` 被写成 `() => true`，也就是这个驱动声称自己目录里的每个模型都能看图。代码没有按模型关闭视觉。

同一张驱动表里的其他引擎不经过这条深圳代理：

- `ClaudeDriver`（`server/drivers/claude.ts`）是本机 Claude Code CLI 的 stream-json 进程，不是直接 `POST /v1/messages`。
- `GrokDriver`（`server/drivers/grok.ts`）用 `createOpenAIChatRuntime` 打 xAI，默认 `https://api.x.ai/v1`。
- `GrokAgentDriver`、`CursorAgentDriver` 等在 `server/drivers/acp/`，是各家 CLI 的 ACP 进程。
- `OpenAICompatDriver` 是用户自己的 OpenAI 兼容地址。
- `openai-responses.ts` 的 Responses 路由只在 `isOpenAIAddress` 判定主机是 `api.openai.com` 时，才因工具拒绝从 Chat Completions 升到 Responses。灵启途驱动的 `apiUrl` 是深圳 `/v1`，不会走这条升格。

失败切换因此也分成两层。桌面层是线程模型退让和同一目录里的快模型改道。公司云层是 `routeLk666Chat`：自动路由的顺序是 `op-5-5`、`sn-5-5`、`fb-5-2`、`hk-5-5`；网络错误或来源被拒才换主机，换的时候保留当前模型；4xx/5xx 或空回复则在同一主机上换下一个目录模型（`lk666-route.mjs` 第 69–78 行、第 109–140 行）。点名的非 Anthropic 协议没有这四个备份。点名的 Anthropic 目录 id 只试它自己和列表里排在它后面的 id。

#### 路径 B：深圳网页聊天和托管任务对话

`startPayServer` 启动时调用 `useCompanyHostedCall`，后者用 `companyConverse` 注册 `setHostedCall`（`pay/server.mjs` 第 1611–1620 行）。密钥只从环境变量 `LINGQITU_LK666_KEY` 或空的时候的 `LK666_API_KEY` 读取（`lk666.mjs` 的 `lk666Key`）。请求体里的密钥被忽略。

`handleDomesticChat` 处理 `POST /api/chat`。它只转发用户文本。省略 `model` 时不把模型名交给路由器，结果是自动路由，响应里也不回模型名。点名时必须是四个目录 id 之一，响应里的 `model` 是显示名。工具、图片、`stream` 都没有放进这次 `routeLk666Chat`。回复只用 `result.text`。只有工具调用、没有文字时，这次网页聊天得到 502 和「云端对话暂不可用」。

`companyConverse` 同样只发一条用户文本，不点名模型，不带工具。注释写明回复文本不是执行证据。派发在执行器是 `hosted` 时才会调用它，对应能力 `company-hosted-chat` 的动作 `converse`。

#### 路径 C：桌面 Harness 与单张截图

`handleDesktopModel` 只认两条路（`pay/server.mjs` 第 929–955 行）：

- `POST /api/cloud/harness` 调用 `domesticHarnessCall`。它把桌面送来的 Chat Completions body 收成路由输入。允许的 `model` 是空、`lingqitu-us`，或四个目录 id。带了 `tools` 或 `stream: true` 就原样交给路由器。成功后把文字和 `toolCalls` 再包装成 Chat Completions JSON，或包装成两帧 SSE 加 `[DONE]`。
- `POST /api/cloud/screen` 调用 `domesticComputerAction`。一张图、一句指令、一个 `computer_action` 工具。返回一个动作对象。

`sendLk666Chat` 在 `stream: true` 时先把整个响应读成字符串，再解析 SSE（第 525–530 行）。Harness 是在整段结果到手之后再合成 SSE。桌面看到的是一次缓冲后的流，不是边收边转的 token 流。这条行为来自源码。它是否在真实 LK666 上把工具参数的增量 JSON 拼对，本次未运行。

媒体不在这三条聊天路径里。`commercial/domestic-video.mjs` 只在设置了 `LINGQITU_MEDIA_URL` 时向一个 `/v1/` 资源做一次提交，之后再取状态。允许的主机仍是两个官方源或回环。它拒绝 `api.openai.com` 和 `us.vgyryo.com`。没有取消调用，没有第二主机。这是一个视频作业客户端。它不是目标系统里的媒体任务管理。US 进程 `commercial/us/video.mjs` 是另一份视频作业代码，本调查没有把它和深圳视频客户端收成同一个产品。

云电脑也分开。`commercial/aliyun-computer.mjs` 是阿里云 ECS 的签名客户端。`commercial/computer.mjs` 管的是账号上的云电脑记录和配对桌面令牌。`commercial/us/computer.mjs` 在 US 进程上打开那台电脑。这些文件不调用 `routeLk666Chat`。

#### 已实现，和只是接口

已经接到生产入口、并且用假 `fetch` 写了测试的部分：

- 四个目录模型的 Anthropic Messages 组包、工具与图片块、SSE 解析、主备主机顺序、402 等上游失败换模型。
- 桌面灵启途驱动把 Chat Completions 形状的回合代理到深圳 Harness，工具循环留在桌面 `openai-chat`。
- 网页聊天的文本自动路由和点名。
- 托管 `converse` 的纯文本调用。
- 单张截图到一个动作对象的组包。

只存在函数、没有挂到上述生产入口的部分：OpenAI Chat、Responses、Gemini 的组包；Responses 的工具调用解析；按模型的能力声明；余额查询；并发限制；197 模型目录同步。

半成品：桌面公司模型的「流式」是缓冲后再合成；`imageInput: () => true` 把视觉能力加给目录里的每一个 id，而用户只核实了 `op-5-5` 和一只 DeepSeek 视觉模型的短请求。`sn-5-5`、`fb-5-2`、`hk-5-5` 的图片、工具和流式，在用户给出的已核实事实里没有逐项短请求。代码仍会在故障时把请求换到它们身上。

### 3.2 能否直接适配 LK666，而不重写现有 Runtime

可以。适配边界已经在，不需要重写 `server/runtime`、Bot 存储或 EngineMemory。

最小改动面在商业适配器和灵启途驱动的目录上：

- 继续用 `LingqituDriver` → `createOpenAIChatRuntime` → 深圳 `/api/cloud/harness` → `routeLk666Chat` → `sendLk666Chat`。桌面工具循环、审批和 MCP 留在 `openai-chat.ts` 与 `chat-mcp-tools.ts`。
- 公司密钥留在深圳进程。桌面只拿 pass。这个分界已经写在 `lingqitu.ts` 第 30–32 行和第 139 行附近的注释和实现里。
- 四个目录模型的 Messages、图片块、工具块，桌面 Harness 已经会转发。用户 11 月 28 日对 `op-5-5` 的短请求说明这条协议在直连时能通。整段桌面回合（多轮工具、截图、审批）对真实 LK666 本次未运行，标待验证。
- 要增加别的协议时，调用方必须显式带上协议和该模型的能力，不能靠 id 前缀。生产入口今天不会带 `protocol`。扩大目录意味着改这些入口和白名单，而不是改 Runtime。

不能动、一动就会碰到用户自带引擎的地方：

- `ClaudeDriver`、`CodexDriver`、`GrokDriver`、`GrokAgentDriver`、`CursorAgentDriver` 以及 `builtIn.ts` 里其余驱动，是用户自己的订阅或密钥。`capability-registry.mjs` 第 9 行的 `OWN_ENGINE` 会把 `claude`、`codex`、`gemini`、`grok`、`openai`、`lingqitu-us` 从商业能力目录里清掉。商业派发因此不会把这些引擎登记成公司能力。
- 把 LK666 的 Messages 塞进 `ClaudeDriver`，会把用户的 Claude Code CLI 路径改成公司云。这是冲突。
- 把桌面 `openai-chat` 的 Responses 升格打开到深圳，会碰到 `isOpenAIAddress` 只认 `api.openai.com` 的条件，也会碰到用户已核实的「`tt-5.4` 经 `/v1/responses` 带工具返回 402」。灵启途驱动不应改去打 Responses，也不应改去打 `api.openai.com` 或 `us.vgyryo.com`。
- US 进程里的 `/v1/chat/completions`、`/v1/responses`、`/v1/computer-use` 仍指向 OpenAI Responses。桌面现行模型调用不走它们。把 LK666 适配做进 US 进程，会把两套上游并到一个进程里。本报告不建议这么做。

Runtime 本身不识别 LK666。`server/core-dispatch.ts` 的 `dispatchAssignment` 只记录作业并调用传入的 `execute`。模型协议不在这里。

### 3.3 Core Agent 有没有自主选择模型和 Bot 的基础

要分开答。当前代码里，两件事都还是「调用方指定」，不是 Core Agent 自己选。

#### 选模型：没有自主选择

`commercial/core-agent.mjs` 不调用 `routeLk666Chat`。`commercial/core-agent.test.mjs` 的源码断言该文件不包含 `routeLk666Chat`。本次未运行该测试。Core Agent 记录上没有模型字段。文件头写明 id 是新的 UUID。`avoidIds`（第 62–68 行）把请求里的 `model`、`modelId`、`botId` 等字符串排除在新 UUID 之外，避免撞车。它不挑选模型，也不拒绝某个模型。默认显示名是「主助理」（第 30 行）。

模型名出现的位置是调用方：

- 网页 `POST /api/chat` 可以点四个目录 id 之一，或省略后走固定顺序 `op-5-5` → `sn-5-5` → `fb-5-2` → `hk-5-5`。
- 桌面 Bot 的 `modelSelection` 由设置或线程保存。`beginTurn` 使用这份选择。
- 托管 `converse` 不点名，固定走自动路由。能力对象上虽然列了 `models`，`companyConverse` 没有读这个数组。

`routeTurn` 的快模型改道和 `threadModelFallback` 的退让，都发生在桌面 Harness，作用域是同一个 Bot 已经配置的引擎。它们不是 Core Agent 按目标挑模型。

所以：存在「人指定模型」和「省略时按固定四模型顺序」。不存在「Core Agent 看过目标之后自己决定用哪个模型」。把固定顺序说成自主选择，超出代码。

#### 选 Bot：没有自主选择

商业派发要求请求体自己带 `capabilityId` 和 `action`。`dispatchTask`（`orchestration.mjs` 第 779–788 行）用 `findCapability(list, body.capabilityId)` 查找。没有根据目标文本挑选能力的函数。`startPayServer` 里没有扫描待派发任务并自动 `dispatchTask` 的循环。`tickAccountComputers` 管的是云电脑空闲，不是目标跟进。

`server/core-dispatch.ts` 的 `dispatchAssignment` 把根作业的 `assignee.botId` 写成字面量 `"core-agent"`（第 135 行），把子作业的 `assignee.botId` 写成传入的 `capabilityId`（第 144 行），线程 id 是 `` `${capabilityId}-work` ``。`taskView` 对外的 `assigneeRef` 同样是 `issued.capabilityId`（`core-agent.mjs` 第 338 行）。能力 id 来自 `capability-registry.mjs`：`company-hosted-chat`、`desktop-runtime`、`local-computer`、`skill:<name>`、`mcp:<name>`。这些 id 不是 `bots.json` 里的 Bot id。

桌面 Bot 存在于 Harness 的 `bots.json` 和 `beginTurn` 的 `botId`。群组目标跑在 `server/` 的 goal-runs（例如测试 `server/group-goal-wait-cap.e2e.test.ts` 请求 `/api/groups/.../goal-runs`）。商业 Goal 在 `commercial/core-agent.mjs`。本调查没有找到把群组 goal-run 写进商业 Goal、或把商业 `assignee.botId` 写成某个 `bots.json` Bot id 的生产代码。

因此不能说：Core Agent 已经能选择 Bot，Bot 已经能完成商业任务，群组 goal-runs 已经和商业 Goal 协作，或者请求结束后还有长期目标在跟进。任务一（商业派发与现有 Bot 身份打通）的设计可以另行存在；`b1d111f` 上这条身份没有接通。本报告不把它写成已实现，也不宣布开工。

#### 和「已经派发到桌面」最接近的一条链

这条链存在，但它不是自主选 Bot，而且中间有一个生产进程没有接上的钩子。

1. 调用方指定 `capabilityId`，例如 `desktop-runtime`，动作为 `work`，执行器是 `runtime`。
2. `executeAction` 在执行器为 `runtime` 时调用 `toolHost`（`orchestration.mjs` 第 330–338 行）。`setRuntimeToolHost` 只在测试里被赋值。`pay/server.mjs` 只调用 `setHostedCall`，不调用 `setRuntimeToolHost`。`server/desktop-runtime-turns.test.ts` 的源码还断言驱动、回合模块和 pay 源码不包含 `setRuntimeToolHost`。生产进程里 `toolHost` 保持 `null`，这次执行立刻返回 `{ text: "", reported: false }`。
3. 若桌面已配对，且这次执行没有被当成已报告的薄证据，任务状态变成 `verifying`，`next.kind` 为 `await_evidence`（第 601–611 行）。
4. 已登录的 `LingqituDriver` 会启动 `installDesktopRuntimeTurns`，每 4 秒读 `/api/core-agent`，对仍处于 `verifying` 且 `await_evidence` 的任务调用桌面 `sendTurn`（`server/desktop-runtime-turns.ts` 第 117–152 行）。这一步用的是灵启途模型回合，工具在桌面执行。

第 4 步是生产代码里的轮询，不是测试专用。它要等第 1–3 步先由某个调用方把任务派到 `verifying`。没有调用方指定能力，轮询看不到任务。轮询打开的线程 id 是 `company-task-${taskId}`，不是 `bots.json` 里某个专业 Bot 的线程。

在这条链上自动替用户选 Bot，今天缺少：谁有权发起派发、能力 id 与 Bot id 的对应、以及 Core Agent 自己的规划回合。补这些应调用现有派发和现有桌面回合，而不是再做一套执行系统。在对应关系写清楚之前自动派发，会把能力 id 当成 Bot。

### 3.4 到 Grok Bot 加 Cursor 式产品，还缺哪些模块

用户的目标能力是：Grok Bot 式的长期伙伴、多 Bot 协作、Cursor 式 Coding Agent、云端电脑、持续执行、多模态创作。LK666 能提供的是模型推理。下面每一行都是灵启途自己的模块缺口。目录里有视频模型，不等于产品里已有媒体任务。

| 目标能力 | 当前代码里已经有的相邻物 | 仍然缺的关键模块 |
| --- | --- | --- |
| 长期伙伴 | 商业 Core Agent 记录（一个账号一条，显示名「主助理」）；桌面多个 Bot，各有 soul 和线程 | 一个会接住用户目标、自己规划并持续跟进的执行中枢。商业目标只随用户动作改状态。模型回复不能把目标标完成（`core-agent.mjs` 文件头和第 784 行） |
| 自己选模型和 Bot | 人指定 `modelSelection`；省略时四个目录 id 的固定顺序；人指定 `capabilityId` | 规划策略：读目标后选定模型、能力或 Bot、执行位置。今天没有这个函数 |
| 多 Bot 协作 | `server/runtime` 的作业、信封和 Bot 之间的回合，服务桌面 Bot | 商业派发的 assignee 仍是能力 id。群组 goal-runs 与商业 Goal 没有接上 |
| Cursor 式 Coding Agent | `CursorAgentDriver`、`CodexDriver`、`ClaudeDriver` 等用户自带 CLI | Core Agent 不会把编码任务交给这些驱动。它们也不是 LK666 模型。公司云路径没有代码工作区回合 |
| 云端电脑 | 阿里云 ECS 客户端、US 进程上的电脑桌面、桌面本机 MCP、`domesticComputerAction` 的单步动作 | 没有一条由 Core Agent 驱动的电脑操作环：截图、动作、审批、执行、再截图，直到验收。LK666 没有电脑操作接口。US 的 `/v1/computer-use` 指向 OpenAI，不在这条产品路径上 |
| 持续执行 | 桌面 routines；商业侧 `recoverInterrupted` 在重启时收拾 `running` / `verifying` | 没有目标级的调度循环在用户离开后继续下一步。本报告不建议往 `server/index.ts` 加这样一个循环当作本次结论的实现 |
| 多模态创作 | 桌面图片输入；商业视频作业客户端；US Responses 可选的 `image_generation` 工具（OpenAI，不是 LK666） | 没有把图像、视频、音频作业挂到目标、任务和验收上的产品模块。Gemini 与 Responses 组包没有接到生产入口。音频不在 `lk666-chat.mjs` 里 |

完成语义保持冻结。`evidenceOk`（`orchestration.mjs` 第 149–156 行）只在状态已是 `completed` 且工具、命令或文件变更计数大于 0 时为真。`evaluateAcceptance`（`task-acceptance.mjs` 第 259 行起）按条件计算，注释写明派发计数、模型文本和 `doneWhen` 都不是证据。本调查没有修改这两处，也不把它们的存在写成「目标已经会被自动核验并继续」。

EngineMemory 的 claim / release / finish 不是本报告要回答的问题。记忆今天有两套相邻实现：`commercial/memory.mjs` 的账号记忆，以及桌面 Bot 工作区记忆。`companyConverse` 会把账号记忆夹进纯文本提示。两套没有合成一个会驱动下一轮执行的记忆。

### 3.5 哪些可以复用，哪些必须重构

明确反对为了接入 LK666 而重写 Runtime、Bot 系统或 EngineMemory。用户自带引擎的驱动也不要并进公司云适配器。

#### 应保留、直接复用

- `ProviderRegistry`、`ProviderDriver`、`ProviderInstance`，以及 `beginTurn` 按 `modelSelection.instanceId` 找驱动的方式。
- `createOpenAIChatRuntime` 的工具循环、图片 data URI、SSE 解析、超时与工具错误分类。灵启途驱动已经坐在上面。
- `LingqituDriver` 的 pass 代理。公司密钥留在深圳。
- `routeLk666Chat` / `sendLk666Chat` 里已经接到生产入口的 Anthropic Messages 路径，包括四个目录 id、图片块、工具块和主备主机常量。
- `company-catalog.mjs` 这四个 id 与显示名。扩大目录时以新的能力记录为准，不要把这四个 id 改名成官方型号。
- 桌面审批、`mountChatTools`、本机电脑 MCP。电脑操作继续由桌面执行。
- `server/runtime` 作为桌面 Bot 之间的作业记录。商业派发已经通过 `dispatchAssignment` 使用它来记账。
- 商业目标、任务、授权、验收的现有语义。完成判断继续冻结。
- 用户自带的 Claude、Codex、Grok API、Grok ACP、Cursor ACP 及其他 `BUILT_IN_DRIVERS`。

#### 必须改或新建的点，以及原因

这些是正确性、协议、安全和身份问题，不是风格问题。

1. 协议来源。现在是一份写死的精确 id 集合，注释却说前缀。空协议会被拒绝，生产入口又不传协议。再加模型时如果按前缀猜，会把该走 Messages 的调用打到 Chat Completions（用户已核实这种打法对 `op-5-5` 带工具会 402），或把不支持工具的模型送进工具循环。应新增一份带协议字段的目录记录，每条模型单独声明文本、工具、图片、流式、媒体。没有声明的模型不能从生产入口发出。
2. 能力被说成全集。`LingqituDriver` 的 `imageInput: () => true` 和 `computerUse: true` 对目录中每个模型成立。用户没有核实全部四个目录模型都有视觉和工具。桌面在故障切换到 `sn-5-5` 等模型时，仍会带上工具和图片。应让切换尊重目标模型的能力声明。
3. 流式是缓冲。`sendLk666Chat` 读完整段再解析，Harness 再合成 SSE。若产品要求真正的逐 token 流，要改的是这一段转发，不是 Runtime。在改完并实测之前，不能把「代码带了 `stream: true`」写成「流式已经可用」。
4. Responses 与 Gemini。Responses 回复解析的 `toolCalls` 恒为空（`lk666-chat.mjs` 第 435–438 行）。Gemini 组包拒绝非字符串内容，工具分支直接失败。这两段不能复用为工具或图片路径。用户已核实 Responses 带工具仍有 402 缺口。保持它们离开桌面默认路径。
5. 错误、余额、并发。所有失败对用户收成同一句「云端对话暂不可用」。402 会换模型，不会查询余额，也不会在同一模型上降级重试。没有并发限制。这是适配器缺口。用换模型掩盖 402，可能在余额不足时把后三个模型也打一遍。
6. 身份。`assignee.botId` 是能力 id 或 `"core-agent"`。桌面专业 Bot 在另一套 id 空间。打通是新的映射和授权，不是替换 Bot 或 Runtime。此映射属于任务一，本报告不授权实现。
7. 规划。选模型和选 Bot 的函数不存在。新的规划应调用现有 `dispatchTask` 和现有驱动。在身份映射完成之前，规划不能把能力 id 假装成 Bot。
8. `setRuntimeToolHost`。生产没有调用点。桌面轮询才是已经编译进 `LingqituDriver.create` 的桥。不要平行再做第三个执行器。任务一需要先决定轮询线程如何对应到一个真实 Bot。
9. US OpenAI 路径。`commercial/us/server.mjs` 的 Responses 与 `/v1/computer-use` 必须留在 LK666 适配之外。不要把公司云切到 `api.openai.com` 或 `us.vgyryo.com`。

视频客户端可以保留为媒体协议的单独适配器。它没有产品级任务、取消和验收，不能算复用为一个创作模块。

## 4. 已确认、待验证、应保留、可进入开发的范围

### 4.1 已确认（`b1d111f` 源码）

- 官方主备主机常量是 `https://api.lk888.ai` 与 `https://api.lk666.ai`。聊天 URL 是源加 `/v1/...`，没有 `/api` 前缀。
- 生产模型入口只自动使用四个目录 id 的 Anthropic Messages。其他协议的组包函数没有被这些入口调用。
- 桌面灵启途驱动不持有公司密钥。它把 Chat Completions 形状的请求代理到深圳 `/api/cloud/harness`，工具循环在桌面。
- Core Agent 的 id 是 UUID，默认名「主助理」。`avoidIds` 只防止 UUID 撞车。
- 派发的 `assignee.botId` 是 `"core-agent"` 或 `capabilityId`。`assigneeRef` 是能力 id。两者都不是 `bots.json` 的 Bot id。
- `setRuntimeToolHost` 没有生产调用。`setHostedCall` 有，且托管对话是纯文本自动路由。
- 桌面驱动在持有配对令牌时会轮询 `verifying` + `await_evidence` 的任务并 `sendTurn`。
- 电脑操作的 LK666 侧只返回动作或 `tool_use`。点击和打字在桌面工具侧。
- US 进程仍有指向 OpenAI 的 `/v1/computer-use`。桌面现行公司模型调用不走它。
- 用户自带 Claude / Codex / Grok / Cursor 等驱动与公司云路由并列注册，商业能力目录会排除自带引擎。

### 4.2 待验证

- 桌面完整回合对真实 LK666：多轮工具、并行工具、复杂参数、失败后再试、图片经 Harness、缓冲 SSE 是否够用。用户 11 月 28 日的证据是短请求，不是这条回合。本次未运行。
- `sn-5-5`、`fb-5-2`、`hk-5-5` 的工具、图片、流式。代码会在 `op-5-5` 失败时换到它们。
- 主备主机切换、目录同步、余额耗尽时的行为。代码会把 402 当成换模型。没有余额 API。
- 120 秒超时和并发在真实链路上的表现。本次未运行。
- 价格、商业条款、模型真实身份。本仓库不能回答。2026-11-08 那份 192 个带价格的盘点与 11 月 16 日无价格快照不是同一份材料，本报告不把它们合成一个价格结论。
- 11 月 16 日「21 个模型不是 normal」和「100% 成功率」都是当天的目录快照，不是灵启途的持续测试。
- 桌面轮询从 `await_evidence` 到证据回写再到验收通过，在真实配对桌面上的整链。测试源码描述了这条形状。本次未运行。
- `LingqituDriver` 对四个模型一律 `imageInput: () => true` 是否和各模型真实能力一致。

### 4.3 应保留的模块

第 3.5 节的复用清单全部保留。特别是：`server/runtime`、Bot 与群组、`LingqituDriver` 与 `openai-chat` 工具循环、深圳 pass 与四个模型的 Messages 路由、授权与冻结的验收、用户自带引擎驱动。不要把灵启途做成模型聚合平台。不要用 LK666 专有接口（本仓库中的 LK666 路径也没有电脑操作专有接口）替换桌面执行。

### 4.4 可进入开发的任务：只排范围，不开工

任务一（商业派发的 `capabilityId` 与 `bots.json` Bot 身份打通）仍然等待用户单独授权。下面的顺序不包含它的实现，也不把它和模型层调查捆成一个开工项。

用户提出的五阶段，对照代码后仍然合适，但每一段的范围要收窄：

1. 第一阶段，LK666 接口适配验证。范围限于已经挂上生产入口的 Anthropic 四模型，外加用户已点名要验证、且必须带显式协议的其他模型。验证项：工具多轮与并行、经 Harness 的图片、缓冲 SSE 是否满足产品、错误与 402、120 秒超时、余额、并发、`api.lk888.ai` 失败后改打 `api.lk666.ai`。不要在这一阶段把 197 个模型接进产品，不要启用 `/v1/computer-use`，不要改去 OpenAI 或 `us.vgyryo.com`。11 月 28 日的短请求算已有证据，不算这一阶段完成。
2. 第二阶段，现有代码映射。本报告就是这一阶段的源码核对。结论：桌面调用层、商业路由、Core Agent 记录、Runtime 记账的位置已经能指认。身份和规划没有接通。
3. 第三阶段，统一模型接入层。范围是在现有 `routeLk666Chat` 与 `LingqituDriver` 上补「协议字段 + 分模型能力 + 故障时不把请求打到没有该能力的模型」。不要新写第二套 Provider 运行时，不要把 Claude / Codex / Grok / ACP 收进这个适配器。不破坏用户自带引擎。
4. 第四阶段，一个真实 Agent 场景。在任务一获授权之前，场景应选用用户已经选定的一个桌面 Bot，其 `modelSelection.instanceId` 为灵启途驱动：用户指令、深圳上的模型推理、桌面工具执行、结果回到同一线程。这是路径 A，代码里闭环的形状已经在。商业 Goal 自动派到某个专业 Bot 依赖任务一，不放进这一阶段的开工范围。
5. 第五阶段，多 Bot 与 Coding Agent。在第四阶段的桌面闭环之后，再谈模型切换、Bot 协作和编码引擎。编码继续用现有 Codex / Claude / Cursor ACP 等用户引擎，由灵启途决定何时调用，而不是由 LK666 目录代替这些引擎。电脑操作继续走桌面 Runtime。长任务持续执行是这一阶段的调度问题，不是再造一个模型网关。

这个顺序比「先写一个新的模型平台」更贴代码。若把第三阶段做成新运行时，会正好踩中用户要避免的事：模型供应重做很久，Core Agent 和执行仍然没有落地。

## 5. 本次没有做的事

- 没有改代码、测试、既有产品文档。没有提交功能。没有建 PR，没有合并，没有部署。
- 没有对 LK666、lk888、yryo4114 发起真实 API 请求，没有使用密钥。
- 没有运行 `commercial/` 或 `server/` 的测试，也没有跑桌面回合。测试文件只作为源码被阅读。
- 没有实施任务一，没有修改 `evidenceOk`、`coreTasks.status`、`evaluateAcceptance`。
- 没有替换 Runtime、EngineMemory 或 Bot 系统，没有往 `server/index.ts` 加调度循环，没有引入 `/v1/computer-use`。
- 没有把 2026-11-08 的价格盘点和 2026-11-16 的无价格目录合成一个结论。
- 没有把「桌面工具循环和商业路由在代码里能接上」写成「生产环境已经跑通」。整链实调用仍是待验证。

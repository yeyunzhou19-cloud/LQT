# 供应商迁移检查

基线为 51d58bed33e500524fbbbdd00111108d6c52c3d0。保留兼容层。检查新提交时执行 `git grep -ilE 'lk666|lk888|lingkeai|yryo4114'`，并审阅下列不依赖代号的入口。

| 入口 | 当前处理和切换条件 |
|---|---|
| commercial/pay/server.mjs | handleDomesticChat、runRoutineConversation、handleDesktopModel、handlePayRequest、useCompanyHostedCall 复用登录和余额。正式切换须检查全部 Pay 实例和实际网关锁。 |
| commercial/core-planner.mjs、commercial/hosted-converse.mjs、commercial/orchestration.mjs | generateCorePlan 和 companyConverse 经 routeLk666Chat。托管任务通过 Pay 检查用户身份与可用额度。不能据规划或对话判定任务验收通过。 |
| commercial/lk666-route.mjs、commercial/lk666-chat.mjs、commercial/lk666.mjs、commercial/chat-stream.mjs | 注册表优先，官方目标固定，sendLqtDirect 不走旧失败重试。只要存在 LQT_GATEWAY_ONLY 就停用旧密钥读取。生产预检要求值为 1。 |
| commercial/lk666-desktop.mjs、server/drivers/lingqitu.ts | domesticHarnessCall 支持指定 Bot 和工具，domesticComputerAction 须单独核实图像及工具能力。桌面实机与工具执行回写仍待测。 |
| commercial/company-catalog.mjs、site/public/app/{catalog.js,client.js,index.html} | 无直连时保留旧目录。Pay 已付款 board 下发手选 ID 和标签，无供应商密钥。显式选项停用时拒绝发送。桌面端手选目录仍需核对。 |
| commercial/domestic-video.mjs、commercial/us/video.mjs、commercial/pass.mjs | 旧视频提交、轮询和结算尚无官方替代。启锁前停接新视频并处理在途订单。停用后不可宣称视频可用。 |
| commercial/us/server.mjs | 兼容 completeWithLk666 仍走共享路由，未接入 Pay 本地用量上下文。禁止为它另配生产直连密钥或将该入口作为第二个付费网关。 |
| deploy/lingqitu/us-entrypoint.sh、deploy/lingqitu/us.env.example、scripts/testing/lingqitu-local-runtime.mjs | 保留兼容变量。上线环境逐项清除旧密钥注入并保持锁。旧文档中的部署拓扑不代表此次选址。 |
| commercial/model-gateway/gateway.mjs | gateway 为备用独立实现，保留独立 SQLite、服务认证和测试，正式嵌入链路不启动。 |

## 复用依据

本次仅参考协议、事件状态和计数方法，没有移植第三方源码或引入新运行依赖。沿用 Node 24 Fetch、ReadableStream、AsyncLocalStorage、BigInt 和现有 Pay 快照单写锁。

- [openai/openai-node · Stream.fromSSEResponse 和 _iterSSEMessages](https://github.com/openai/openai-node/blob/cfaf336ad1288a2bd5f656a32d595926f117fa05/src/core/streaming.ts#L106) 与 [ChatCompletionStream 测试](https://github.com/openai/openai-node/blob/cfaf336ad1288a2bd5f656a32d595926f117fa05/tests/lib/ChatCompletionStream.test.ts#L232)。参考增量帧、取消监听清理和终止错误。LQT 在 commercial/chat-stream.mjs 的 readChatStream 及 commercial/lk666-chat.mjs 的 streamParts 保留 Web Streams、密钥跨帧过滤与原有工具格式。无需引入整个 SDK。
- [anthropics/anthropic-sdk-typescript · MessageStream.#accumulateMessage](https://github.com/anthropics/anthropic-sdk-typescript/blob/36669d1d1fb1e2fc17c687b97b3cf6291d5ee919/src/lib/MessageStream.ts#L626) 和 [测试](https://github.com/anthropics/anthropic-sdk-typescript/blob/36669d1d1fb1e2fc17c687b97b3cf6291d5ee919/tests/api-resources/MessageStream.test.ts#L144)。参考块索引、取消、消息起始与增量的累计计数。commercial/chat-stream.mjs 只向用户发送文本，commercial/model-gateway/usage.mjs 的 observe 分别处理普通输入、缓存读写和累计输出。两个 SDK 均为 Apache-2.0，允许商用。若以后分发移植代码，须保留许可及适用 NOTICE、标注变更并核对专利及商标条款。
- [BerriAI/litellm · cost_per_token](https://github.com/BerriAI/litellm/blob/76997d2f1a1ff67a094b602d0d75670b2483eacd/litellm/cost/dispatch.py#L57) 和 [CLAUDE_HAIKU_4_5_CACHE_READ 用例](https://github.com/BerriAI/litellm/blob/76997d2f1a1ff67a094b602d0d75670b2483eacd/tests/integration/cost_calculation/cases/anthropic.py#L71)。仅参考区分缓存、输入、输出费用。commercial/model-gateway/usage.mjs 的 estimate 使用服务端版本化费率与整数计算。不加载上游价表和 Python 运行时。开源部分 MIT 允许商用，复制需保留版权和许可声明，企业目录另行授权。

还筛查了 Portkey-AI/gateway@669825cbe89ee51569918b8f78a9db486fd69dd4、songquanpeng/one-api@8df4a2670b98266bd287c698243fff327d9748cf、QuantumNous/new-api@9fd2b450fc1704a7c429abe078403ec76b760071、Helicone/helicone@e50da43d7689a41fb3f51998591656d2b9fd3577、vercel/ai@7309a128ddb74a5a4506331ce6a1b88b55e369c4、rexxars/eventsource-parser@ef73492b50dffdfaae1247745bac44513799dacf。现有 Pay、S7 流读取与独立进程已有对应能力，不新增账户系统、网关进程、持久化服务和协议依赖。

## 首轮旧代号检索清单

以下为集成时检索 lk666 或 lk888 的 47 个文件。测试、声明和归档文档单独保留，文件名命中不代表线上访问。
- commercial/acceptance-1.0.test.mjs
- commercial/chat-stream.test.mjs
- commercial/conversations.test.mjs
- commercial/core-agent.test.mjs
- commercial/core-planner.mjs
- commercial/domestic-computer.test.mjs
- commercial/domestic-video.mjs
- commercial/domestic-video.test.mjs
- commercial/hosted-converse.mjs
- commercial/hosted-converse.test.mjs
- commercial/lk666-chat.d.mts
- commercial/lk666-chat.mjs
- commercial/lk666-chat.test.mjs
- commercial/lk666-desktop.mjs
- commercial/lk666-desktop.test.mjs
- commercial/lk666-route.mjs
- commercial/lk666-route.test.mjs
- commercial/lk666.d.mts
- commercial/lk666.mjs
- commercial/memory.test.mjs
- commercial/model-gateway/README.md
- commercial/model-gateway/embedded.test.mjs
- commercial/model-gateway/integration.test.mjs
- commercial/model-gateway/providers.test.mjs
- commercial/model-gateway/verification.txt
- commercial/orchestration.test.mjs
- commercial/pass.mjs
- commercial/pay/goals-client.test.mjs
- commercial/pay/server.mjs
- commercial/pay/server.test.mjs
- commercial/us/server.mjs
- commercial/us/server.test.mjs
- commercial/us/video.mjs
- commercial/us/video.test.mjs
- deploy/lingqitu/us-entrypoint.sh
- deploy/lingqitu/us.env.example
- docs/deploy/phase-c.md
- docs/engineering/DEVELOPMENT_ROADMAP.md
- docs/product/TECHNICAL_ARCHITECTURE.md
- docs/ui/hosted-chat-markdown/README.md
- docs/verification/evidence/bot-dispatch-live-2026-12-15.md
- docs/verification/hosted-runtime.md
- scripts/testing/lingqitu-local-runtime.mjs
- server/drivers/lingqitu.test.ts
- site/own-engine.test.mjs
- src/lib/web-client-path.test.ts
- src/lib/windows-desktop-path.test.ts

## 支付通知

核查 [alipay/alipay-sdk-nodejs · AlipaySdk.checkNotifySignV2 / checkNotifySign](https://github.com/alipay/alipay-sdk-nodejs/blob/e1676390871eb7a69b4f81aa15de8327ac15738a/src/alipay.ts#L985) 和 [通知验签测试](https://github.com/alipay/alipay-sdk-nodejs/blob/e1676390871eb7a69b4f81aa15de8327ac15738a/test/alipay.test.ts#L1325)。参考验签先于业务变更的边界。SDK 兼容不同 sign_type 处理，LQT 继续使用 commercial/alipay.mjs 已有 RSA2 检查，不增加算法回退。commercial/pay/server.mjs 的 alipayNotify 确认商户与订单后调用 commercial/pay/settlement.mjs 的 settleNotification。退款语义来自本地隔离测试约定，未获真实支付宝验证。上游 [MIT](https://github.com/alipay/alipay-sdk-nodejs/blob/e1676390871eb7a69b4f81aa15de8327ac15738a/LICENSE.txt) 允许商用，复制和分发需保留版权与许可文本。只参考行为，未复制代码，未引入 SDK 及其 urllib、crypto-js、@fidm/x509 等依赖。

## 供应商请求号关联

- [OpenAI APIPromise.withResponse](https://github.com/openai/openai-node/blob/cfaf336ad1288a2bd5f656a32d595926f117fa05/src/core/api-promise.ts#L69) 和 [client-behavior 测试](https://github.com/openai/openai-node/blob/cfaf336ad1288a2bd5f656a32d595926f117fa05/tests/client-behavior.test.ts#L402) 使用 x-request-id。
- [Anthropic APIPromise.withResponse](https://github.com/anthropics/anthropic-sdk-typescript/blob/36669d1d1fb1e2fc17c687b97b3cf6291d5ee919/src/core/api-promise.ts#L89) 和 [响应关联测试](https://github.com/anthropics/anthropic-sdk-typescript/blob/36669d1d1fb1e2fc17c687b97b3cf6291d5ee919/tests/index.test.ts#L1320) 参考最终响应的关联方式。Anthropic 读取 request-id。
- 对应 commercial/lk666-chat.mjs 的 sendPrepared 和 commercial/model-gateway/usage.mjs 的 supplierReference。仅读响应头并记录摘要，未移植 SDK、重试或客户端返回逻辑。两项目许可与兼容性见上方复用依据。

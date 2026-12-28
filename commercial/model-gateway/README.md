# LQT 内部模型网关

## 首选方式：嵌入 LQT 后端

普通聊天使用自动模型，Core Agent 复用同一后端。每个后端实例只选一个供应商。仅在供应商允许的地区、主体和数据范围内启用。部署前核实 [OpenAI 支持地区](https://help.openai.com/en/articles/7947663) 和 [Anthropic 支持地区](https://www.anthropic.com/legal/supported-regions)。配置项只记录运维确认，无法验证服务资格。不得将密钥注入前端、日志或版本库。

### OpenAI 或 Anthropic 官方接口

在后端密钥管理中配置下表同一列的四个变量后重启。仅设置已获授权的供应商密钥。

| 变量 | OpenAI | Anthropic |
| --- | --- | --- |
| LQT_DIRECT_PROVIDER | openai | anthropic |
| LQT_DIRECT_APPROVED | openai | anthropic |
| LQT_DIRECT_MODEL | 账户可用且支持 Chat Completions 的 gpt- 开头模型 ID | 账户可用的 claude- 开头模型 ID |
| 密钥变量 | LQT_OPENAI_API_KEY | LQT_ANTHROPIC_API_KEY |

请求固定发送到 https://api.openai.com/v1/chat/completions 或 https://api.anthropic.com/v1/messages。禁用重定向。选择官方接口后缺少配置、指定其他模型、协议不一致或供应商出错都会失败，不自动切换。未指定供应商但残留官方接口配置也会拒绝调用。现有前端手选目录未新增这些模型，使用自动模式。嵌入模式会汇总流式回复后返回，未实现逐字推送。

上线前在获授权的隔离环境用测试账户发一条无敏感信息的消息，核对供应商用量、会话和余额。回滚时恢复之前整组配置并重启。清空全部直连配置会恢复旧路由。独立进程仍仅支持 DeepSeek。

### DeepSeek

在已有 LQT 后端的服务端密钥配置中添加 LQT_DEEPSEEK_API_KEY，重启后端。普通聊天选择自动模型，默认 deepseek-flash。Core Agent 的 companyConverse 共用同一调用路径。无需单独启动网关、开户、配内部令牌或数据库。不会新增对外路由。保留原有登录与余额检查，不改变扣费规则。只在已获得授权、允许把相关工作数据发往 DeepSeek 的服务环境中启用。

该配置适用于共用 routeLk666Chat 的请求。设置后仅接受默认模型或显式 deepseek-flash、deepseek-v4-pro，前端模型选择仍受原有目录限制。其他模型明确失败。上游故障不会回退旧供应商。未设置或空字符串保持旧路由。桌面看屏、视频等专用入口仍可能需要旧配置。独立进程的日限、并发和 SQLite 日志不适用于嵌入模式。此处没有新增按 Token 结算。

测试命令（仓库根目录）：

```sh
node --test commercial/hosted-converse.test.mjs commercial/lk666-chat.test.mjs commercial/lk666-route.test.mjs commercial/model-gateway/*.test.mjs
```

嵌入模式使用模拟上游和模拟支付，未完成真实会员端到端验证。以下仅为备用独立进程，常规接入跳过后续步骤。

Node 24.24，零第三方依赖。独立运行，默认关闭。仅接 DeepSeek 官方 HTTPS 服务，两种接口协议都返回 DeepSeek 的模型结果。没有 GPT 或 Claude 路由，不替换用户请求的模型，也不接受自定义目的地址。部署前核对供应商合同、数据处理范围及终端服务资格。

## 备用独立进程（仅限灵启途后端）

仅允许同机 LQT 后端调用。所有路径含健康检查均验证 x-lqt-service-key，缺失或错误返回 403。业务接口另验账户凭证。LQT_SERVICE_KEY 为独立的 32 字节随机数，编码成 64 个小写十六进制字符，仅由后端和网关持有。凭证不可复用。不得通过公网、反向代理或隧道公开端口。禁止下发凭证至 Electron、网页、移动端或外部调用方。生产后端应从已验证会话选择账户并构造内部请求，禁止透传客户端指定的内部请求头。持有服务凭证的进程具备调用能力，需隔离服务运行账户并限制密钥读取。旧版本不支持这一限制。

## 从仓库根目录验证

```sh
node --test commercial/model-gateway/gateway.test.mjs
```

在受控服务器用密钥管理服务注入 DEEPSEEK_API_KEY 和 LQT_ACCOUNTS。后者为 JSON 数组，每项含 id、key、daily 三个字段。id 为稳定账户标识，key 为独立生成的随机凭证，daily 为每日请求上限正整数。单账户本机试运行可使用下面的 Bash 命令。密钥不写入代码、聊天或客户端包。

```bash
umask 077
mkdir -p "$HOME/.lqt-gateway"
export LQT_DB="$HOME/.lqt-gateway/usage.sqlite"
read -rs -p 'DeepSeek key: ' DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
export LQT_SERVICE_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export LOCAL_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export LQT_ACCOUNTS="$(node -p "JSON.stringify([{id:'local',key:process.env.LOCAL_TOKEN,daily:10}])")"
export LQT_ENABLE_DEEPSEEK=yes
node commercial/model-gateway/gateway.mjs &
gateway_pid=$!
sleep 1
curl -fsS -H "x-lqt-service-key: $LQT_SERVICE_KEY" http://127.0.0.1:8787/healthz
curl -fsS -H "x-lqt-service-key: $LQT_SERVICE_KEY" -H "Authorization: Bearer $LOCAL_TOKEN" http://127.0.0.1:8787/v1/models
curl -fsS -H "x-lqt-service-key: $LQT_SERVICE_KEY" -H "Authorization: Bearer $LOCAL_TOKEN" http://127.0.0.1:8787/v1/usage
# 完成后关闭
kill "$gateway_pid"
unset LQT_SERVICE_KEY DEEPSEEK_API_KEY LOCAL_TOKEN LQT_ACCOUNTS LQT_ENABLE_DEEPSEEK
```

生成请求使用 POST /v1/chat/completions 或 POST /v1/messages。除内部服务凭证外，两者都接受网关的 Bearer 凭证或 x-api-key，二选一。请求体为 JSON，例如以下内容。真实调用会向 DeepSeek 发送数据并可能产生费用。

```json
{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":128,"stream":true}
```

只透传代码中列明的字段，其他字段忽略。支持工具声明和 SSE 透传，不负责实际执行工具。请求体上限 512 KiB，max_tokens 默认 2048，至多 4096。单进程并发上限 32，单账户 2，超时 90 秒。禁止跟随上游重定向。

## 记账与上线边界

SQLite 按 UTC 日期和账户原子记录调用尝试。通过校验后先占用次数，上游失败、超时、中断也计次，不自动重试。pending 表示未记录最终状态，delivered 只说明传输结束。日志表只存请求编号、账户标识、日期、时间、模型、路由与状态。定期按组织留存策略清理。次数限制不能代替金额预算。

该服务仅监听 127.0.0.1。独立进程的计数器与 Pay 互相独立。生产接入前需完成账户会话绑定、密钥轮换、费用预留和实际结算、敏感数据保护、入口 TLS 与限流、多实例一致性及桌面实测。禁止将上游密钥发给终端用户。

## 验证记录

2026-12-28，Node 24.24.0，隔离环境使用本地 HTTP 服务、临时 SQLite 和模拟上游。独立进程另核验健康、模型清单、首次用量为零、数据库权限 0600，随后停止。未连接真实付费服务，未启动完整 LQT 应用。测试摘要见 verification.txt。

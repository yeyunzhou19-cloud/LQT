# LQT 内部模型网关

## Pay 内嵌接入

客户端沿用 LQT 登录会话和会员额度。只有后端接触供应商密钥。不要给用户分配网关凭证。无需创建网关数据库或启动独立进程。[集成进度和验收证据](PROGRESS.md) · [旧路径清单与开源来源](MIGRATION.md)

### 首次配置

1. 确认经营主体、用户所在地、终端服务授权、数据流向、隐私告知及留存要求。核对 [OpenAI 支持地区](https://help.openai.com/en/articles/7947663)、[Anthropic 支持地区](https://www.anthropic.com/legal/supported-regions) 和各供应商现行条款。未确认的模型保持禁用。配置开关无法证明合规。
2. 在受控的 Pay 服务端固定设置 `LQT_GATEWAY_ONLY=1`。只通过服务端密钥注入提供各供应商变量。禁止写入客户端、日志、镜像或 Git。旧视频路径在此锁下不可用。
3. 将下列示例替换为授权的实际型号和已核实能力，通过服务端环境变量 `LQT_MODEL_REGISTRY` 注入 JSON。示例全部关闭，预检会失败。将获批条目的 `enabled` 与 `approved` 设为 true，删除不可用路由。默认模型必须可用。

```json
{
  "version": 1,
  "defaultModel": "gpt-example",
  "models": [
    {"id":"gpt-example","provider":"openai","approved":false,"enabled":false,"selectable":true,"capabilities":{"streaming":true,"tools":true,"images":false}},
    {"id":"claude-example","provider":"anthropic","approved":false,"enabled":false,"selectable":true},
    {"id":"deepseek-example","provider":"deepseek","approved":false,"enabled":false}
  ],
  "routes": {"planner":"claude-example","hosted":"gpt-example","desktop":"gpt-example"},
  "bots": {"example-bot":"deepseek-example"}
}
```

默认密钥变量分别为 `LQT_OPENAI_API_KEY`、`LQT_ANTHROPIC_API_KEY`、`LQT_DEEPSEEK_API_KEY`。轮换池可在条目中指定同供应商的 `keys` 变量名数组，例如 `["LQT_OPENAI_API_KEY_A","LQT_OPENAI_API_KEY_B"]`。任何一项缺失都会阻止该模型调用。轮询选择一次，不在失败后换钥重发。更换密钥后重启 Pay，复查原会话。按供应商紧急撤销流程处理泄露。

网页从已付费账户的 `/api/board` 获取允许手选的 ID 和标签。仅 `selectable:true` 对用户可见。路由顺序为显式型号、服务端确认的 Bot、用途、默认型号。没有按地区和套餐细分的运行时策略，配置 `allowedRegions` 或 `allowedPlans` 的模型一律拒绝。不得混用服务范围不一致的用户群。明确指定模型不可用时返回失败。上游报告的型号须一致或带日期版本后缀。

请求目标固定为 OpenAI 的 `/v1/chat/completions`、Anthropic 的 `/v1/messages` 或 DeepSeek 官方兼容端点。禁止重定向。直连请求体上限 512 KiB，输出请求上限 4096 Token，超时 120 秒。图像需显式启用，DeepSeek 路径不支持。结构化输出和温度设置未开放。网页与桌面 harness 对合法 SSE 实时发送文本，工具参数拼接完成后校验并交付。JSON 回复、无增量回调的调用和规划仍为聚合模式。

### 预检、恢复与回滚

- 运行 `node commercial/model-gateway/check.mjs`。退出码 0 只表示离线路由、基本配置，以及桌面、看屏幕和 Bot 所指型号已声明所需的图片与工具能力。不会发起模型请求。用现有 Pay 启动方式运行 `node commercial/pay/server.mjs`，保留既有登录、邮件、签名和存储配置。生产收款在代码中仍关闭。
- 先停止旧写入进程，备份 Pay 快照和配置。首次读旧快照以空表初始化 modelUsage。文件模式保留同卷 writer 锁，PostgreSQL 使用专用会话持锁。只允许一个 Pay 写入者，禁止并行部署独立账本。不得把本地快照上传到 GitHub。
- 上线前用测试账户核查未付费拒绝、原登录会话、撤销密钥、流式取消、重复请求和重启恢复。未完成服务授权前仅使用隔离测试。监测 429、503、interrupted、未结算预留、成本未知占比和快照体积。出现异常停流、保留账本、核对订单和供应商用量。禁止重放未知调用。
- 回滚优先恢复上次通过预检的配置，保留路由锁。需回滚程序时先停止写入，确认旧版可保留新回执。否则保持停流并离线对账。禁止直接用旧快照覆盖新订单。
- 单实例默认平台并发 32、每用户 2，可设 `LQT_MODEL_CONCURRENCY` 和 `LQT_USER_CONCURRENCY`。可选 `LQT_MODEL_DAILY` 统计每用户 UTC 当日调用预留，含失败。可选 `LQT_MODEL_RETENTION_DAYS` 在后续调用时按 UTC 日清理已结束记录。均为正整数。默认无每日次数上限和自动清理，生产前须确认限额与留存策略。

### 内部成本

模型条目可选 rates，要求 currency 三位大写代码、source 不含认证信息和查询参数的公开 HTTPS 价格来源、version 版本号。input、output、cacheRead、cacheWrite 为每百万 Token 对应的百万分之一货币单位整数。input 不含缓存命中。仅适合经核对的固定费率，分档、动态价格和不同缓存写入期限不能直接套用。用量缺失、未配价格、返回不同日期快照或未成功的调用都保留未知成本。actualCost 留待供应商账单核对。

受控离线环境可用 `node commercial/model-gateway/report.mjs < pay-snapshot.json` 读取授权导出的本地快照。报告含用户和任务标识，按敏感数据保护，禁止上传。按 UTC 用户日和模型、Bot、任务汇总，区分币种、失败数和未知成本。一个账务任务的额度只记一次，按快照中首次出现的调用日归集。仅覆盖仍在快照内的网关调用，不能代替财务账单。

### 旧版单供应商兼容

保留 `LQT_DIRECT_PROVIDER=openai` 或 `anthropic`，配同名 `LQT_DIRECT_APPROVED`、授权的 `LQT_DIRECT_MODEL` 和对应密钥。旧的 DeepSeek 单密钥模式仍兼容，正式切换使用带审批的注册表。移除所有直连配置且未设置锁会恢复旧路由。不要用清空变量的方式停服。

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

### 按供应商明细核对

在受控离线环境执行 `node commercial/model-gateway/report.mjs --statement < comparison.json`。输入包含 Pay 快照 snapshot 和同一范围内的最终费用明细数组 statement。每条记录须提供 provider、requestId（上游请求号）、model、currency 和 micros（整数微货币单位）。此文件含敏感数据，仅供离线核对，禁止上传。

OpenAI 读取 x-request-id，Anthropic 读取 request-id。DeepSeek 仅在实际响应提供 x-request-id 时记录，真实可用性待核实。Pay 用量表只保留按供应商区分的请求号摘要。逐请求账单是否可得取决于实际服务合同和导出能力。汇总账单不可冒充逐请求明细。

仅按唯一请求和一致型号归属费用。summary 标出未匹配、重复、模型差异、估算差异和未完成但已计费的调用。days 按币种分列 statementMicros 与 estimatedMicros，缺少可核实明细的调用计入 unverifiedCalls。客户端额度、原始快照和 actualCost 不变。退出码 0 表示未发现差异，1 表示需检查，2 表示输入无效。

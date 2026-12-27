# LQT 内部模型网关

Node 24.24，零第三方依赖。独立运行，默认关闭。仅接 DeepSeek 官方 HTTPS 服务，两种接口协议都返回 DeepSeek 的模型结果。没有 GPT 或 Claude 路由，不替换用户请求的模型，也不接受自定义目的地址。部署前核对供应商合同、数据处理范围及终端服务资格。

## 仅限灵启途后端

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

该服务仅监听 127.0.0.1。未修改现有模型路由、Pay 或 quota.mjs。生产接入前需完成账户会话绑定、密钥轮换、费用预留和实际结算、敏感数据保护、入口 TLS 与限流、多实例一致性及桌面实测。禁止将上游密钥发给终端用户。

## 验证记录

2026-12-28，Node 24.24.0，隔离环境使用本地 HTTP 服务、临时 SQLite 和模拟上游。独立进程另核验健康、模型清单、首次用量为零、数据库权限 0600，随后停止。未连接真实付费服务，未启动完整 LQT 应用。测试摘要见 verification.txt。

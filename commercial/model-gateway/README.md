# LQT 本地模型网关

Node 24.24，零第三方依赖。独立运行，默认关闭。仅接 DeepSeek 官方 HTTPS 服务，两种接口协议都返回 DeepSeek 的模型结果。没有 GPT 或 Claude 路由，不替换用户请求的模型，也不接受自定义目的地址。部署前核对供应商合同、数据处理范围及终端服务资格。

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
export LOCAL_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export LQT_ACCOUNTS="$(node -p "JSON.stringify([{id:'local',key:process.env.LOCAL_TOKEN,daily:10}])")"
export LQT_ENABLE_DEEPSEEK=yes
node commercial/model-gateway/gateway.mjs &
gateway_pid=$!
sleep 1
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS -H "Authorization: Bearer $LOCAL_TOKEN" http://127.0.0.1:8787/v1/models
curl -fsS -H "Authorization: Bearer $LOCAL_TOKEN" http://127.0.0.1:8787/v1/usage
# 完成后关闭
kill "$gateway_pid"
unset DEEPSEEK_API_KEY LOCAL_TOKEN LQT_ACCOUNTS LQT_ENABLE_DEEPSEEK
```

生成请求使用 POST /v1/chat/completions 或 POST /v1/messages。两者都接受网关的 Bearer 凭证或 x-api-key，二选一。请求体为 JSON，例如以下内容。真实调用会向 DeepSeek 发送数据并可能产生费用。

```json
{"model":"deepseek-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":128,"stream":true}
```

只透传代码中列明的字段，其他字段忽略。支持工具声明和 SSE 透传，不负责实际执行工具。请求体上限 512 KiB，max_tokens 默认 2048，至多 4096。单进程并发上限 32，单账户 2，超时 90 秒。禁止跟随上游重定向。

## 记账与上线边界

SQLite 按 UTC 日期和账户原子记录调用尝试。通过校验后先占用次数，上游失败、超时、中断也计次，不自动重试。pending 表示未记录最终状态，delivered 只说明传输结束。日志表只存请求编号、账户标识、日期、时间、模型、路由与状态。定期按组织留存策略清理。次数限制不能代替金额预算。

该服务仅监听 127.0.0.1。未修改现有模型路由、Pay 或 quota.mjs。生产接入前需完成账户会话绑定、密钥轮换、费用预留和实际结算、敏感数据保护、入口 TLS 与限流、多实例一致性及桌面实测。禁止将上游密钥发给终端用户。

## 验证记录

2026-12-27，Node 24.24.0，隔离环境使用本地 HTTP 服务、临时 SQLite 和模拟上游。独立进程另核验健康、模型清单、首次用量为零、数据库权限 0600，随后停止。未连接真实付费服务，未启动完整 LQT 应用。测试摘要见 verification.txt。

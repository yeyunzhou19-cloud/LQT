# 内嵌网关交接

工作分支 `feat/lqt-embedded-gateway-integration`。从 S7 的 91bd5eb80c25ecce79a7504c7e2a0bef38c9fa00 集成独立网关分支 cda4663c488b148122f4c61600f771fd172ded8b。两者分别比 main 的 d69c26cc4d36e9762209481a305908adbb971cd3 多 270 和 23 个提交。合并点 82cb82c，后续检查点 41b3d97、e5f501e、1a698ad、49196be、51d58be。未改源分支和 main。不要直接将集成分支的全部历史视作本轮新增代码。

| 项目 | 本地已核实 | 未完成或边界 |
|---|---|---|
| P0-01 | 原分支 45 项复跑，合入 S7 后复用增量传输和快照写入锁 | 远端 CI 另查 |
| P0-02 | 模拟注册、验签、商户及应用校验、付款后原会话聊天、失败释放、回调幂等、账户隔离与重启恢复 | PAYMENTS_OPEN 仍为 false。现有 p70、p140、p700、p1400 均为充值次数。真实付款、退款撤权、异常订单对账和正式会员定价尚未验收 |
| P0-03 | 三供应商同进程，固定目标、密钥池、显式选择及拒绝静默切换 | 按市场和会员等级细分权限、真实型号可用性待核实 |
| P0-04 | 模拟三供应商 SSE 首帧先于结束到达。实际本机 HTTP 串联网页客户端函数、Pay、模拟 OpenAI 与归档。保留代码块和换行 | 未测真实桌面渲染，非流式上游无逐字推送，工具参数只在完整后交付 |
| P0-05 | 规划、托管和桌面入口测试，Pay 关联 Bot、任务和线程。隔离 Runtime 测试 | 真实双 Bot、多轮外部工具、长任务返回验收仍待联调 |
| P0-06 | check.mjs 离线检查配置，服务端环境注入及轮换测试 | 不验证服务资格或实际 API Key 有效性 |
| P0-07 | Pay 内嵌官方调用保存用量，离线日报分币种及未知项。按现有任务收费，规划和托管只增加权益检查 | 缺少实际账单、退款对账、套餐利润和告警。缺价不推算。调用成功与用户最终结算分开核查 |
| P0-08 | 旧路由锁与清单见 MIGRATION.md | 视频、旧 US 入口和部署环境待切换 |
| P0-09 | 单写入者、并发和日限、超时取消、启动时释放未完成聊天并保留冲突标记。旧客户端须携带稳定 requestId 才能跨重试去重 | 未验证多活、压测、全路径取消和外部账单异常恢复。不可开启多活写入 |
| P0-10 | Node 24.22.3 隔离应用 launch、doctor 返回 connected，packaged=false，正常停止 | 没有真实桌面、供应商、生产数据或商户交易 |
| P0-11 | README.md 有配置、锁、预检和回滚步骤 | 不具备生产放行结论。需经营主体、地域、隐私、密钥和费用授权 |

## 复验

代码为 51d58bed33e500524fbbbdd00111108d6c52c3d0。[CI 52345298883](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/52345298883) 与本地结果分开看。以下套件有重叠，不能相加。原始 verification.txt 保留不变。

- 原分支基线 45/45。首次集成 35/45，修复增量回调丢失后 45/45。
- 早期 Pay 源码契约断言 100/101，恢复兼容调用形式后 130/130。流解析 146/147，将参数校验移动至工具交付前后 151/151。网页目录签名与登出顺序断言 13/15，修正后含恢复用例 16/16。
- 51d58be 网关 60/60，扩展 156/156，站点含隔离 PostgreSQL 349/349，均无失败或跳过。Oxlint --deny-warnings 和 git diff --check 通过。另在 1a698ad 验证桌面、派发和驱动 Vitest 31/31，未运行完整桌面套件。

```sh
node --test commercial/hosted-converse.test.mjs commercial/lk666-chat.test.mjs commercial/lk666-route.test.mjs commercial/model-gateway/*.test.mjs
node --test commercial/hosted-converse.test.mjs commercial/lk666-chat.test.mjs commercial/lk666-route.test.mjs commercial/model-gateway/*.test.mjs commercial/lk666-desktop.test.mjs commercial/core-planner.test.mjs commercial/pay/server.test.mjs site/app-pay.test.mjs commercial/pay/goals-client.test.mjs commercial/acceptance-1.0.test.mjs commercial/chat-stream.test.mjs
node scripts/run-site-tests.mjs
pnpm exec vitest run server/desktop-runtime-turns.test.ts server/core-dispatch.test.ts server/drivers/lingqitu.test.ts
```

下一步优先核对 CI、模拟退款与撤权、真实桌面取消和双 Bot 会话隔离。所有可能产生真实供应商费用、收款或部署的步骤先取得授权。

远端 preflight 通过。[Windows browser identity 日志](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/52345298883/job/161899465487) 已核实 downloads.vgyryo.com 出现 ERR_TLS_CERT_ALTNAME_INVALID。继续延期，保留证书校验。其余作业以 GitHub 最终状态为准。最新网关复跑逐项输出见 [verification-integration.txt](verification-integration.txt)。

## 工具协议与取消补验

在 c004a80 之后补齐指定工具到 Claude 的转换。三种模拟供应商均经 domesticHarnessCall 接收分片 JSON 参数并将工具结果按原 ID 回传同一模型。损坏的历史参数在发请求前拒绝。工具结果为测试输入，没有执行真实工具。网页客户端函数收到首个文本帧后主动取消，实际本机 HTTP 断开触发模拟上游 AbortSignal。核验已释放额度、没有新增归档，重复请求没有第二次调用。

按上述命令重跑网关 63/63、扩展 159/159、站点 352/352，均为零失败、零跳过。保留 51d58be 的远端运行记录，最新 CI 请按分支 HEAD 查询。

## 支付退款与异常对账补验

基于 6ca9b2990a52f03382c1538c2483338f97bfb9f4。Pay 仍关闭真实收款。没有调用退款 API。复用 commercial/alipay.mjs 的 verifyAlipayNotify 和 Pay 原有独占快照写入。商业套餐未改。商户配置须包含 LINGQITU_ALIPAY_SELLER_ID。新支付要求交易号，快照仅存带前缀的交易号摘要，不能跨订单复用。新订单独立持有额度包，原有余额不拆分。

- 本地模拟的全额退款凭证须通过验签、应用、商户、交易号和金额检查，且 trade_status 为 TRADE_CLOSED、refund_fee 等于全额。须在授权沙箱用真实报文验证字段和语义才能放行。不能把关单单独解释成全额退款。
- 撤销该订单授权总额及未用余额。正在执行的请求可能仍产生供应商费用，后续释放不再回补已撤销的包。不会从其他订单追扣。先到的全额退款阻止后到的付款回调再次开通。
- 部分退款、仅关单、异常额度归属、无交易绑定的旧已付订单进入人工核对范围，返回 failure，不直接改余额。支付平台可能重发通知。不能将该行为当作已完成的部分退款规则。暂未实现商户主动查询或自动补账。
- 仅限受控环境运行 `node commercial/pay/reconcile.mjs < input.json`。输入为含 snapshot 和可选 statement 的 JSON 对象。snapshot 使用 Pay 离线快照。statement 必须是同一商户同一截止时间的完整最终状态数组，每笔一行，字段 out_trade_no、trade_no、total_amount（两位小数字符串）、status（paid 或 refunded）。省略 statement 只查内部一致性。输入含敏感数据，不得提交。退出码 0 表示未发现差异，1 表示需核查，2 表示输入无效。工具只读，不能证明外部账单真实性。异常时先核验原始商户记录，禁止自动补发权益。

隔离测试使用临时密钥、本地 HTTP、模拟回调、模拟模型和隔离 PostgreSQL。Node 24.22.3 下专项 126/126，站点 358/358，均零失败零跳过，套件重叠。复跑命令如下。

```sh
node --test commercial/pay/{server,reconcile}.test.mjs commercial/{quota,alipay,hosted-converse,lk666-chat,lk666-route}.test.mjs commercial/model-gateway/*.test.mjs site/app-pay.test.mjs
node scripts/run-site-tests.mjs
```

## 双 Bot 与供应商账单隔离复验

退款检查点 806b9744ca4b6fe73074f2253e57f07992f4295c。其后扩展现有 commercial/core-decide-capability.test.mjs 的 S7 接力用例。真实 Pay 任务凭证和 handleDesktopModel 依次选择模拟 OpenAI、Anthropic，临时目录写入、读取两份文件，校验绑定用户、任务、Bot、线程、assignment、用量与结构化证据。验证同一凭证重放被拒、两次扣费后停止调度。Runtime 派发、模型回复和工具执行器为测试替身，没有启动真实桌面或使用真实供应商账户。

账单测试验证跨供应商同号、缺号、重复、模型冲突、异常调用仍产生费用等情况。用量日报新增只读 --statement 模式，未收到真实账单，不作实际费用结论。专项 142/142、站点 360/360、桌面与派发 Vitest 31/31 均通过。专项沿用退款补验命令并加入 commercial/core-decide-capability.test.mjs。Oxlint 和 diff 检查通过。摘要见 [verification-settlement.txt](verification-settlement.txt)。

历史运行 52345298883 的 [macOS smokes](https://github.com/yeyunzhou19-cloud/LQT/actions/runs/52345298883/job/161899465003) 因 GitHub 托管运行器容量不足未取得 runner，作业取消。不得将其记作测试成功或代码失败。

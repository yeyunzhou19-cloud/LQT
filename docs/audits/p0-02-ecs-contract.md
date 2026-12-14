# P0-02 · 本机 ECS 替身复用审查

REVIEW。以 [#86](https://github.com/yeyunzhou19-cloud/LQT/pull/86) 的 25688427 为父提交，较 main 2aed29dc 只新增 server/testing/aliyun-ecs-stub.ts。该文件仅依赖 Node 内置模块，沿用仓库 Apache-2.0。建议复用这一份替身，仅供隔离测试。

Node 24.22.3 执行 `node --test commercial/aliyun-computer.test.mjs`，10 通过，0 失败或跳过。保留原有 4 项，包括独立签名向量。新增 6 项通过真实 commercial 适配器或本机账户 HTTP 接口验证。ECS 测试限制请求到随机回环端口，拒绝重定向，每例关闭服务。没有调用真实云服务。

- server/aliyun-computer.ts 复用 commercial 操作。签名校验需显式传入测试 secret。错误签名返回 403，未授权开机在 RPC 前拒绝。
- 按 InstanceName 查询，创建返回 InstanceIdSets，启动、停止、删除按 InstanceId 操作。两个账户并发开机后分别验证休眠、唤醒和删除。创建生效后返回 503 的重试仅创建一次。
- RunCommand 与 DescribeInvocationResults 覆盖取消、超时后删除、非零退出码、UTF-8 输出和错误。没有执行真实系统命令。

## 仍需验证

替身按名称覆盖记录，无法靠最终数量证明同账户并发创建幂等，须额外统计 RunInstances 调用。当前按名称查询没有分页，替身也不校验标签归属、区域、访问密钥 ID 或分页。不能用它证明云侧隔离。账户替身需固定 token 才区分会话，零额度响应与 allowed=false 测试分别成立，尚未串联真实服务端会话及购买门控。进入 Provider 改造前仍需隔离服务端集成验证。未改生产逻辑。

## 桌面服务端复核（基于 6a4231ed）

通过真实 installAccountComputerSync、provisionBoat 和本机回环 HTTP 替身串联账户、额度和 ECS。修复前两个机器人同时开机，RunInstances 实测为 2，断言期望 1。桌面服务现在按账户共享正在进行的开机请求，每次调用先重新检查额度，成功或失败均释放记录。

- `vitest run server/account-computer-*.test.ts` 共 3 个文件、12 项通过。新增 5 项覆盖零额度、额度接口 503、缺失或无效会话、同账户并发、在途请求期间额度耗尽、不同账户隔离及失败重试。
- `node --test commercial/aliyun-computer.test.mjs` 10 项通过。`oxlint --deny-warnings .` 与 `tsc -p tsconfig.server.json` 均通过。
- 仅限同一桌面服务进程内的开机请求。未验证跨进程幂等、真实支付服务、实际云资源或完整桌面 UI。未更改购买条件。
- 回滚时同时撤销本次服务端修改和对应测试文件，保留之前的商业适配器测试与替身。

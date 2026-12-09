# 三个 Provider 离线工具复测摘要

测试目标：`server/openai-tools.e2e.test.ts`

结果：退出码 0；测试文件 1/1 通过；测试 3/3 通过。

总耗时：27.99 秒；三项测试执行耗时 26.11 秒。

| Provider | 结果 | 单项耗时 | 场景证据数 |
| --- | --- | ---: | ---: |
| `openaiCompat` | 通过 | 9.065 秒 | 9 |
| `groq` | 通过 | 8.467 秒 | 8 |
| `meta` | 通过 | 8.577 秒 | 8 |

三个 Provider 均覆盖 `allow`、`deny`、`cancel`、`text`、`ordinary`、`selected`、`scope-empty`、`tools-off`；`openaiCompat` 另覆盖 `announced`。

允许和选定范围场景生成预期 fixture 文件并完成任务；拒绝场景按原断言以失败状态结束且不生成文件；取消场景验证取消和工具拒绝结果；空范围及关闭工具场景不启动 MCP、不发送工具定义。原测试同时验证工具结果进入后续模型请求及最终回答。

这是本地隔离 fixture 与假 Provider 结果，不是真实 LK666 验收。

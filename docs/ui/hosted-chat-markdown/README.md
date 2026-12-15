# 账号聊天流式结算格式

PR #94，源码修改前 `8067490`，修改后 `a3ed9bb`。两版使用相同响应、主题、窗口尺寸和隔离组件入口。

| 主题 | 修改前 | 修改后 | 交互录屏 |
| --- | --- | --- | --- |
| Daylight | ![修改前](ui94-before-daylight.png) | ![修改后](ui94-after-daylight.png) | [前](ui94-before-daylight.mp4) / [后](ui94-after-daylight.mp4) |
| Midnight | ![修改前](ui94-before-midnight.png) | ![修改后](ui94-after-midnight.png) | [前](ui94-before-midnight.mp4) / [后](ui94-after-midnight.mp4) |

Linux Electron 43.7.9，Xvfb，1280×900。实际挂载 `LingqituModelNote`、项目 CSS 及 React 组件。通过 `launchVerificationServer` 和 `mountPreview` 启动一次性目录中的测试服务，账号与聊天响应来自 loopback HTTP 替身。测试驱动在输入框键入 Show the result 后提交。HTTP 先发送 delta，再于 1500 ms 后发送 result。回复含两个段落和两行代码块。修复前结算时换行折叠、代码围栏显示成文本，修复后增量与结算内容均使用现有 `ChatMarkdown`。

四段 MP4 均已完整解码校验，时长约 4.1 秒。截图中的账号说明为所拍源码的既有文案，存储地域未经本次取证核实。截图仅展示实际账号聊天组件，未覆盖主聊天 Runtime、Windows 原生窗口或真实在线模型。Electron 共享内存报错后，取证进程使用关闭 sandbox 的隔离启动参数，业务源码权限保持原有配置。没有生产数据或生产付费调用。

## 验证结果

- `node node_modules/vitest/vitest.mjs run src/components/LingqituAccount.stream.test.ts src/lib/hosted-chat-stream.test.ts src/lib/lingqitu-chat.test.ts src/lib/bottom-follow.test.ts src/components/mascot-clock.test.ts src/components/ChatMarkdown.test.ts`，退出码 0，171 项通过。
- `node --test commercial/pay/server.test.mjs`，退出码 0，42 项通过。
- `node --test commercial/chat-stream.test.mjs commercial/lk666-desktop.test.mjs`，退出码 0，16 项通过。
- `node --test electron/home-window-states.node-test.mjs`，退出码 0，8 项通过。
- `ffmpeg -v error -i <录屏> -f null -`，四段录屏退出码均为 0。

本次验证涵盖流式 Markdown 结算和原有 transport 回归。地图缩放与拖拽、完整应用内状态切换、在线模型首字延迟和 Windows 原生窗口仍需各自实机验收。

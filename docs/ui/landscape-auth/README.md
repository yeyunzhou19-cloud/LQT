# 桌面账号入口

基于 aa698acf 的独立界面验证。截图由 Linux Chromium 渲染 LingqituGate，使用真实语言包和编译后的样式。预览关闭开发模式，隔离聊天和额度组件，拦截远程请求。未启动 Electron，未连接真实认证服务。

| 场景 | 截图 |
| --- | --- |
| 注册 | [1040 × 760](register.png) |
| 登录 | [1040 × 760](login.png) |
| 重设密码 | [1040 × 760](reset.png) |
| 深色注册 | [1040 × 760](dark.png) |
| 窄窗口注册 | [390 × 720](narrow.png) |

使用仓库配置运行 `pnpm exec vitest run src/components/LingqituAccount`，4 个文件、12 项通过。新增用例覆盖密码显隐、注册和登录切换、密码重置入口、记忆邮箱、验证码发送和协议确认。测试使用模拟响应。

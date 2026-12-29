# 页面与界面清单

对照提交：分支 `cursor/full-product-ui-polish-0b79`，基线 `22bb55034d1ec12f6d9a03b2286c38cd1f841e99`。
本清单按当前仓库源码扫描，不是验收完成记录。未在真实客户端打开的页面，不记为已验证。

调查线索不是已确认缺陷。Goal、Project、Task、Thread 的划分仍待确认，本清单不改产品对象。

## 入口与账号

| 界面 | 源码 | 说明 |
| --- | --- | --- |
| 会话门 | `src/components/LingqituAccount.tsx` 的 `LingqituSessionGate` / `LingqituGate` | 注册、登录、重设密码、手机号继续。全屏门。支付开关保持关闭。 |
| 登录欢迎 | `src/components/LingqituWelcome.tsx` | 登录后的欢迎与外观。 |
| 浏览器登录 | `src/pair/BrowserSignInPage.tsx` | 配对浏览器登录。 |
| 配对页 / 会话结束 | `src/pair/PairPage.tsx` | `App` 在会话结束后只渲染此页。 |
| 云欢迎 | `src/components/cloud-welcome/CloudWelcome.tsx`, `WelcomeKeeper.tsx`, `WelcomeBring.tsx` | 首次云端路径。 |
| 云意向 / 引擎登录 / 云设置 | `src/components/CloudIntent.tsx`, `CloudEngineSignIn.tsx`, `CloudSetup.tsx`, `CloudHowTo.tsx` | 首次云端后续步骤。 |
| 引导门 | `src/components/onboarding/WelcomeGate.tsx`, `WelcomeFlow.tsx` | 欢迎流。 |
| 认识页 / 首席介绍 | `src/components/onboarding/MeetScreen.tsx`, `ChiefIntro.tsx` | 认识与首席介绍。 |
| 连接 AI / 登录条 | `src/components/onboarding/ConnectAi.tsx`, `SignInPill.tsx` | 引导中的连接。 |
| 聚光 / 首次对话导览 / 导览 | `src/components/onboarding/Spotlight.tsx`, `FirstConversationTour.tsx`, `GuidedTour.tsx` | 导览层。 |
| 空壳 / 共享工作区提示 | `src/components/onboarding/EmptyChatShell.tsx`, `SharedWorkspaceHint.tsx` | 首席步骤未完成时的空壳。 |

## 工作区主视图

`src/App.tsx` 的主栏分支：

| 视图 | 源码 |
| --- | --- |
| 对话 | `src/components/ChatView.tsx`, `Composer.tsx`, `ChatMarkdown.tsx`, `ChatEmptyState.tsx`, `ChatErrorBanner.tsx`, `ChatHeadPill.tsx`, `JumpToLatestButton.tsx` |
| 群聊 | `src/components/GroupView.tsx` |
| 团队地图 | `src/components/TeamMapPage.tsx` |
| 文件 | `src/components/FilesView.tsx` |
| 网页面板 | `src/components/WebPanelPage.tsx` |
| 例行与日历 | `src/components/TriggersPage.tsx`, `RoutineCalendarPage.tsx` |
| 本地虚拟机工作区 | `src/components/LocalVmWorkspace.tsx` |
| 空壳 / 加载 / 无引擎 | `EmptyChatShell`, `LingqituModelNote`, `App.tsx` 加载主栏 |
| 懒加载等待 | `src/components/lazy-screens.tsx` | 分块未到时显示「正在打开…」，失败时显示重新加载。 |

侧栏：`Sidebar.tsx`, `SidebarTiles.tsx`, `SidebarInboxRow.tsx`。默认列表行；只有置顶后才出现大磁贴。未置顶的主助理也是列表行。

## 侧栏、条带与面板

| 界面 | 源码 |
| --- | --- |
| 应用设置 | `SettingsModal.tsx` 及分区：general, appearance, companion, engines, connections, decisionModel, imageGeneration, skills, desktopWorkspaces, computer, logins, cloudAccount, organization, usage, backups, import, people, botAccess, activity, workspaces, experimental |
| 简易设置页 | `SettingsSimplePages.tsx`：general, botAccess, ai, computer, billing, updates |
| 机器人设置 | `BotSettingsDialog.tsx`, `bot-panel/`, `bot-settings/` |
| 电脑面板 | `ComputerPanel.tsx` |
| 远程桌面 | `remote-desktop-panel.tsx` |
| 房间面板 | `room-panel/RoomPanel.tsx` |
| 检查器 | `InspectorPanel.tsx` |
| 活动 | `ActivityPanel.tsx` |
| 收件箱 | `inbox/InboxPanel.tsx` |
| 通知 | `NotificationsPanel.tsx` |
| 插件 | `PluginsPanel.tsx` |
| 命令面板 | `CommandPalette.tsx` |
| 快捷键 | `KeyboardShortcutsModal.tsx` |
| 地点栏 / 添加地点 | `PlacesRail.tsx`, `PlaceAddSheet.tsx` |
| 应用通知队列 | `AppNotices.tsx` |
| 更新条 / 更新指示 | `UpdateBanner.tsx`, `UpdateIndicator.tsx`, `UpdatesConsent.tsx` |
| 云休眠 / 连接 / 发送条 | `CloudAsleepStrip.tsx`, `LiveConnectionStrip.tsx`, `CloudSendStrip.tsx` |
| 本机电脑边框与点头 | `LocalComputerBorder.tsx`, `LocalComputerNod.tsx` |
| 实时通话 | `LiveCallHost.tsx`, `CallView.tsx` |
| 远程助理设置 | `RemoteAgentSettingsPanel.tsx` |

## 对话框与库

| 界面 | 源码 |
| --- | --- |
| 新建机器人 | `NewBotDialog.tsx` |
| 模板 / 团队库 | `TeamLibraryPanel.tsx`, `ReadyBotGallery.tsx`, `TeamImportDetails.tsx` |
| 分享团队 | `ShareTeamDialog.tsx` |
| 添加云 | `CloudAddDialog.tsx` |
| 手机应用 | `PhoneAppDialog.tsx` |
| 机器人上限 | `BotLimitPopup.tsx` |
| 归档机器人 | `ArchivedBotsPanel.tsx` |
| 组织库 | `TeamLibraryPanelOrg.tsx` |
| 额度提示 | `LingqituQuotaNotice.tsx` |

模板卡片和用户创建的 Dot 使用产品吉祥物：彩色圆本身是外圈，白色脸和眼睛保留。不另画外圈。模板之间颜色不重复，用户创建的 Dot 之间颜色不重复。同一模板或 Dot 的颜色跨重新加载保持不变。命名色板用完后另配一个未占用的颜色，不循环回已用颜色。

## 官网与网页客户端

| 页面 | 路径 |
| --- | --- |
| 首页 | `site/index.html` |
| 帮助 | `site/help/index.html` |
| 反馈 | `site/feedback/index.html` |
| 隐私 | `site/privacy/index.html` |
| 协议 | `site/terms/index.html` |
| 网页客户端壳 | `site/public/app/index.html` |
| 网页客户端模块 | `site/public/app/client.js`, `catalog.js`, `goals.js`, `pay.js`, `memory.js`, `own-engine.js`, `activity.js`, `dispatch.js` |

## 桌面壳可见面

Electron 主进程还拥有窗口框、托盘、错误页、通话面板、出借活动窗等。对应源码在 `electron/main.mjs`, `electron/home-window.mjs`, `electron/error-pages.mjs`, `electron/talk-panel.mjs`, `electron/lending-activity-window.mjs`。这些面要在桌面壳里打开才算验证，浏览器预览不能代替。

## 扫描计数

- 主视图：8（对话、群聊、地图、文件、网页、例行、本地虚拟机、加载/空壳）
- 账号、配对与引导：上表入口组
- 设置分区：21 个高级分区 + 6 个简易页
- 侧栏面板、条带与对话框：上表所列
- 官网静态页：5
- 网页客户端：1 壳 + 8 个脚本模块

按可打开界面计，总数 48。已改源码 13。隔离预览已打开 25。安装后桌面已验收 0。仍未打开 23。逐页状态见 `08-final-acceptance.md`。

## 已在隔离预览里打开过的面

隔离句柄来自 `control-lingqitu ui launch`，预览 `http://127.0.0.1:5173/__threads.html`。这不是安装后桌面版验收。

| 面 | 证据 | 结果 |
| --- | --- | --- |
| 对话 + 默认列表侧栏 | `screenshots/after/chat-list-sidebar.png` | 未置顶时 0 个大磁贴，列表行可见 |
| 模板库吉祥物 | `screenshots/after/templates-mascot.png` | 16 张卡片，产品吉祥物，无另画外圈 |
| 置顶后大磁贴 | `screenshots/after/sidebar-pinned-tile.png` | 置顶后出现大磁贴，未置顶行仍是列表 |
| 设置 General / Computer / Usage / Updates / More | `screenshots/after/settings-*.png` | 简易设置可打开。预览没有桌面 offer 桥 |
| 团队地图 | `screenshots/after/team-map.png` | 四个 Dot 使用产品吉祥物，颜色不重复 |
| 自动化、收件箱、搜索、新建菜单 | `screenshots/after/automations.png` 等 | 已打开 |
| 新建群聊、群聊设置、空群聊 | `screenshots/after/new-group-chat.png` 等 | 占位句完整可见 |
| 登录门 | `screenshots/after/login-gate.png` | 紫色山景、左侧品牌、右侧注册表单仍在 |
| 官网与网页客户端登录 | `screenshots/after/site-*.png` | 静态页可打开。购买仍关闭 |

基线 `22bb5503` 的 before 截图在 `screenshots/before/`。

# 页面与界面清单

对照提交：分支 `cursor/full-product-ui-polish-0b79`，基线 `22bb55034d1ec12f6d9a03b2286c38cd1f841e99`。
本清单按当前仓库源码扫描，不是验收完成记录。未在真实客户端打开的页面，不记为已验证。

## 入口与账号

| 界面 | 源码 | 说明 |
| --- | --- | --- |
| 会话门与登录欢迎 | `src/components/LingqituAccount.tsx`, `src/components/LingqituWelcome.tsx` | 登录、注册、重设、额度与方案展示。支付开关保持关闭。 |
| 浏览器登录 | `src/pair/BrowserSignInPage.tsx` | 配对浏览器登录。 |
| 配对页 / 会话结束 | `src/pair/PairPage.tsx` | `App` 在会话结束后只渲染此页。 |
| 云欢迎 / 意向 / 引擎登录 | `src/components/cloud-welcome/CloudWelcome.tsx`, `src/components/CloudIntent.tsx`, `src/components/CloudEngineSignIn.tsx` | 首次云端路径。 |
| 引导与导览 | `src/components/onboarding/*.tsx` | 欢迎流、认识页、首席介绍、聚光、首次对话导览。 |

## 工作区主视图

`src/App.tsx` 的 `activeView`：

| 视图 | 源码 |
| --- | --- |
| 对话 | `src/components/ChatView.tsx`, `Composer.tsx`, `ChatMarkdown.tsx`, `ChatEmptyState.tsx`, `ChatErrorBanner.tsx` |
| 群聊 | `src/components/GroupView.tsx` |
| 团队地图 | `src/components/TeamMapPage.tsx` |
| 文件 | `src/components/FilesView.tsx` |
| 网页面板 | `src/components/WebPanelPage.tsx` |
| 例行与日历 | `src/components/TriggersPage.tsx` |
| 本地虚拟机工作区 | `src/components/LocalVmWorkspace.tsx` |
| 空壳 / 加载 / 无引擎 | `EmptyChatShell`, `LingqituModelNote`, `App.tsx` 加载主栏 |

侧栏：`Sidebar.tsx`, `SidebarTiles.tsx`, `SidebarInboxRow.tsx`, `SidebarPhoneHero.tsx`。默认列表行；只有置顶后才出现大磁贴。

## 侧栏与面板

| 界面 | 源码 |
| --- | --- |
| 应用设置 | `SettingsModal.tsx` 及 `SECTIONS`：general, appearance, companion, engines, connections, decisionModel, imageGeneration, skills, desktopWorkspaces, computer, logins, cloudAccount, organization, usage, backups, import, people, botAccess, activity, workspaces, experimental |
| 简易设置页 | `SettingsSimplePages.tsx`：general, botAccess, ai, computer, billing, updates |
| 机器人设置 | `BotSettingsDialog.tsx`, `bot-panel/` |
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
| 地点栏 | `PlacesRail.tsx` |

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

模板卡片和用户创建的 Dot 使用产品吉祥物：彩色圆本身是外圈，白色脸和眼睛保留。不另画外圈。

## 官网与网页客户端

| 页面 | 路径 |
| --- | --- |
| 首页 | `site/index.html` |
| 帮助 | `site/help/index.html` |
| 反馈 | `site/feedback/index.html` |
| 隐私 | `site/privacy/index.html` |
| 协议 | `site/terms/index.html` |
| 网页客户端 | `site/public/app/index.html` |

## 扫描计数

- 主视图：8（对话、群聊、地图、文件、网页、例行、本地虚拟机、加载/空壳）
- 账号与引导入口：上表 5 组
- 设置分区：21 个高级分区 + 6 个简易页
- 侧栏面板与对话框：上表所列
- 官网与网页：6

合计按可打开界面计，后续验收表以本清单为底，打开一页记一页。当前已改代码但尚未用隔离客户端逐页截图的，仍算未验证。

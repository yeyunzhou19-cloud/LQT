# 动效

对照 `src/styles.css` 与 `site/styles.css`。本轮没有新增 Motion 依赖。

## 时长

应用内常用进入动效在 160–220ms：

| Token | 时长 |
| --- | --- |
| `--animate-workspace-in` | 0.16s |
| `--animate-msg-in` | 0.18s |
| `--animate-panel-in` | 0.19s |
| `--animate-pop-in` | 0.20s |
| `--animate-sheet-in` | 0.22s |

引导页的 `rise` 为 0.32s，只用于首次出现。团队地图上电脑呼吸和虚线流动是循环动效，表示真实运行状态，不表示虚假进度。

官网对话气泡和页头使用 `rise`，约 0.22–0.3s。

## 减少动效

`src/styles.css` 有 13 处 `prefers-reduced-motion`。`site/styles.css` 有 3 处。减少动效时，电脑光晕、连线流动、发送描边和官网 rise 动画关闭。

吉祥物在列表和模板卡片上使用 `motion="none"`，避免无事件时持续晃动。

## 未改

没有为了装饰增加新的循环动画。没有用动画假装任务进度。

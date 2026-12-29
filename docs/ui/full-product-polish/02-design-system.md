# 设计系统

对照当前仓库的 `src/styles.css` 与登录门 `src/components/LingqituGate.css`。这里记录已经落地的 token，不是另起一套视觉。

品牌、吉祥物和紫色身份保持不变。登录页保留紫色山景、左侧品牌栏和右侧登录/注册表单。

## 颜色

Midnight 默认值：

| Token | 值 | 用途 |
| --- | --- | --- |
| `--color-app` | `#14141b` | 窗口底 |
| `--color-panel` | `#0f0f15` | 侧栏与次级面 |
| `--color-card` | `#21212b` | 卡片 |
| `--color-ink` | `#f4f4f8` | 主文字 |
| `--color-ink-secondary` | `#f4f4f8ab` | 次文字 |
| `--color-accent` | `#615fda` | 主操作 |
| `--color-focus` | `#8f8df0` | 键盘焦点 |
| `--color-danger` | `#ff6b7a` | 破坏性操作 |
| `--color-success` | `#38d591` | 成功 |

皮肤只改这些自定义属性。Daylight 等浅色皮肤在同一文件里另有一组值。对比度由 `pnpm check:contrast` 测量。

吉祥物外圈是身体本身的圆，不是另画的环。模板之间、用户创建的 Dot 之间颜色不重复。命名色板用完后另配未占用颜色。

## 字体与字号

界面使用 Inter 与 Geist。常见层级：

- 页面标题约 17px，半粗
- 正文 13–14px
- 辅助说明 12–13px，次级墨色

## 间距、圆角、焦点

圆角 token：`--radius-sm` 4px，`--radius-md` 6px，`--radius-lg` 8px，`--radius-xl` 12px，`--radius-2xl` 16px。菜单圆角 `--radius-menu` 12px。

设置弹层是居中玻璃面，宽不超过 1040px，高不超过 760px。手机上设置改为底部升起的全宽页。

焦点环使用 `--color-focus`。禁用控件降低不透明度，不靠改文案表示不可用。

## 本轮改过的呈现

- 空对话吉祥物 72px，重试按钮可见。
- 懒加载等待句「正在打开…」。
- 新建群聊对话框加宽，占位句不再被裁切。
- 文件页在没有 Cloud 或还没有共享文件夹时，用居中空状态，原文案不变。

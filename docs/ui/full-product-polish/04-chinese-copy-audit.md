# 中文文案核对

对照：`src/locales/zh.json`、`src/locales/zh-tw.json`，以及界面仍直接写出的中文。术语以产品文档为准。Bot 与 Core Agent 的用户称呼在术语表里仍有待确认项，本轮不把「智能体」整表改成「机器人」。

## 已符合的例句

| 键 | 当前简体 |
| --- | --- |
| `error.plain.unreachable` | 暂时连不上{app}。请检查网络连接后重试。 |
| `composer.placeholder.bot` | 和 {name} 说点什么… |
| `helperIntro.ask.overview` | 帮我看看各个机器人的任务进度 |
| `routines.empty` | 暂时没有安排。 |
| `automations.empty.title` | 设好触发条件，让机器人自动执行任务 |

## 本轮已改

- 简体空状态里剩余的「暂无…」改成「还没有…」：方案、活动、通知、自动化记录、活动面板。
- 简体里「灵启途」两侧多余空格已去掉。`灵启途 Cloud` 中间的空格保留。
- 登录门 `lingqitu.gate.network` 改为「暂时连不上。请检查网络后重试。」
- 懒加载失败句改为「这个页面打不开。请重新加载窗口后再试。」并补上等待句「正在打开…」。
- 繁体空状态里的「尚無…」改成「還沒有…」或与简体对应的句子。`helperIntro.ask.overview` 改为「幫我看看各個機器人的任務進度」。`automations.empty.title` 改为「設好觸發條件，讓機器人自動執行任務」。`routines.empty` 改为「暫時沒有安排。」

「尚無法使用」「供應商尚無法使用」表示能力还不可用，不是空列表，未改。

## 仍保留、待确认

| 位置 | 现状 | 原因 |
| --- | --- | --- |
| `chat.openProfile`、`composer.mention.agent`、`rename.agent` 等 16 处「智能体」 | 未改 | 用户日常称呼是「机器人」还是「智能体」，术语表未拍板。 |
| `src/lib/lingqitu-chat.ts`、`src/lib/own-engine.ts`、`shared/lingqitu-service.ts`、站点脚本里的「网络错误，稍后重试」 | 未改 | 多处测试锁定这句。其中一部分是对外隐藏供应商细节的统一失败句，改它会碰到支付与账号失败语义。 |
| 支付、登录、额度相关句子 | 未改业务含义 | 本轮不改支付、认证、计费语义。`PAYMENTS_OPEN` 保持关闭。 |

## 未做全局替换

没有对「机器人 / 智能体 / 助手」做全文替换。占位符 `{name}`、`{app}`、`{count}` 保持原样。

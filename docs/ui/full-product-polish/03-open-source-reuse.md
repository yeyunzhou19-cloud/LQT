# 开源对照

对照日期：2026-12-28。下列仓库克隆在调查机 `/tmp/oss-research/`，SHA 与许可证均从该克隆的 `HEAD` 和许可证文件核对。本轮不新增这些依赖，只借用交互想法。Cherry Studio 是 AGPL-3.0，不复制其代码。LobeHub 与 Open WebUI 的许可证不是可随意并入本仓库的宽松许可，同样只看交互，不搬源码。

| 项目 | SHA | 许可证 | 本轮用法 |
| --- | --- | --- | --- |
| [assistant-ui/assistant-ui](https://github.com/assistant-ui/assistant-ui) | `f4f2c971b9ea5eba4a562c48050b9e23fe20dfbe` | MIT | 想法 |
| [open-webui/open-webui](https://github.com/open-webui/open-webui) | `8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4` | Open WebUI License（含品牌限制） | 想法 |
| [CherryHQ/cherry-studio](https://github.com/CherryHQ/cherry-studio) | `504b7842302c804b7640397b8789d956705b1315` | AGPL-3.0 | 只看，不复制 |
| [assistant-ui 所用滚动](https://github.com/assistant-ui/assistant-ui) | 同上 | MIT | 想法 |
| [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | `00d00f6a6c64c5854dcfa5be1351d9f00c57383c` | MIT | 想法 |
| [radix-ui/primitives](https://github.com/radix-ui/primitives) | `63495be8a67acc9bd9343df8e187a42e5bd6d0b0` | MIT | 想法 |
| [motiondivision/motion](https://github.com/motiondivision/motion) | `84cf060860b54a053c51414606fec8e96a7332e3` | MIT | 想法 |
| [TanStack/virtual](https://github.com/TanStack/virtual) | `8235608ec222a82bb2a990f6c56f0e7ffcc15a2d` | MIT | 想法 |
| [lucide-icons/lucide](https://github.com/lucide-icons/lucide) | `89204a69c8cfa63369fdf300cd89540144ec69be` | ISC | 仓库已依赖 `lucide-react` |
| [microsoft/vscode](https://github.com/microsoft/vscode) | `5a56265bc564145b0f4ca5a774abff090fe89144` | MIT | 想法 |

## 已核对路径

| 想法 | 路径 | 对灵启途的含义 |
| --- | --- | --- |
| 对话贴底与用户上滚后停止跟随 | `assistant-ui/packages/store/src/utils/thread-viewport-auto-scroll.ts` | 已有 `JumpToLatestButton` 与底部跟随。不引入 assistant-ui。 |
| Markdown 文本原语 | `assistant-ui/packages/react-markdown/src/primitives/MarkdownText.tsx` | 继续用现有 `ChatMarkdown`。 |
| 消息列表与占位 | `open-webui/src/lib/components/chat/Messages.svelte` | 空对话、加载、回到底部可对照，不搬 Svelte。 |
| 贴底滚动 | `lobehub/src/hooks/useAutoScroll.ts` | 只对照，不引入。 |
| 虚拟列表聊天示例 | `virtual/examples/react/chat/src/main.tsx` | 长对话可考虑虚拟化。当前未改消息列表实现。 |
| 对话框焦点与关闭 | `primitives/packages/react/dialog/src/dialog.tsx` | 现有对话框继续用仓库自己的实现。 |
| 对话框外观克制 | `ui/apps/v4/registry/new-york-v4/ui/dialog.tsx` | 少阴影、少装饰。 |
| 减少动效 | `motion/packages/framer-motion/src/utils/reduced-motion/use-reduced-motion.ts` | 动效需尊重系统减少动效。本轮未新增 Motion 依赖。 |
| 图标无障碍 | `lucide/docs/how-to/accessibility.md` | 装饰图标保持 `aria-hidden`，有动作的按钮保留名字。`JumpToLatestButton` 已有 `aria-label`。 |
| 聊天列表密度 | `vscode/src/vs/workbench/contrib/chat/browser/widget/chatListWidget.ts` | 侧栏默认列表行，不改成大卡片墙。 |
| 贴底 | `cherry-studio/src/renderer/components/chat/messages/list/useAutoStickToBottom.ts` | 只确认同类问题存在，不复制 AGPL 代码。 |

## 明确不采用

- 不把 LobeHub、Open WebUI、Cherry Studio 的界面或吉祥物搬进灵启途。
- 不新增 assistant-ui、TanStack Virtual、Motion 依赖，除非后续单独决定。
- 不复制其他产品的名称、分组或图标。

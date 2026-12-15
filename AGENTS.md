# lingqitu agent notes

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

## Comments

Write a comment only for what the code cannot say:

- a license or attribution notice;
- a fact forced by something outside this code (a vendor, CLI, OS, browser,
  Electron or protocol behaviour), with its version when it has one;
- the doc comment of a public contract: the wire types in `shared/`, the
  driver interface, the preload bridge, `config.json` fields people edit;
- a link to an upstream issue;
- a security invariant or a known open risk.

Do not narrate what the next line does, restate a name, record history ("used
to", "no longer", PR or issue numbers, plan or slice names: git has it), point
at other files, draw banners or leave commented-out code. When our own code
needs a paragraph to explain a surprise, change the code instead: a better
name, a type, an extracted function, one shared helper. A rule ("never X",
"must match Y") belongs in a type, a test or a lint rule. Never suppress a lint
rule that guards correctness; fix the code.

More specific `AGENTS.md` files override this note within their directories.

## Multi-model development coordination / 多模型接力

Before changing code, read the [live coordination issue #96](https://github.com/yeyunzhou19-cloud/LQT/issues/96) and [development coordination rules](docs/engineering/DEVELOPMENT_COORDINATION.md). Continue the existing task ID, branch and verified remote checkpoint; confirm exclusive write ownership with the owner or designated coordinator before modifying files. Save small, sanitized checkpoints and record actual test results. A model/session limit is not permission to overwrite another worktree or bypass acceptance. If coordination or authorization cannot be verified, remain read-only. These rules do not authorize merges, deployment or changes to product/security contracts.

## 接手灵启途

Start with [`HANDOFF.md`](HANDOFF.md). Then read the product and engineering docs in the order that file gives. The short Chinese restatement below matches that handoff. If this section and an older sentence ever pull in opposite directions, keep both and mark the conflict 待确认. As of the 2026-12-04 archive, the comment rules above and the investigation discipline below apply to different moments: comment rules apply while code is already being changed; the discipline below applies when the user has not asked for a code change.

先读 [`HANDOFF.md`](HANDOFF.md)。然后按它给出的顺序读 `docs/product/` 和 `docs/engineering/`。先理解现有代码，再考虑修改。不要按 PRD 另起一套系统。不要自行改产品方向。

长期愿景、1.0 要求和当前代码实现是三层，不要写成同一件事。调查线索不是已确认缺陷。未决问题不能单方面拍板，尤其是 Goal、Project、Task、Thread 的划分。术语以 [`docs/product/GLOSSARY.md`](docs/product/GLOSSARY.md) 为准，产品概念和仓库里的实现要分开。

当前阶段的工程纪律在用户没有明确要求改代码时仍然有效：只做只读调查，不主动提交功能、代码、测试或部署，不自行进入 Stage C，不改已经要求的语义。不要把进程退出、工具调用成功、证据存在和验收完成混成一件事。`471f0a6d` 不是可靠工程基线。代码是否已经做到，要对照当前仓库重新核对，以 [`docs/engineering/ENGINEERING_STATUS_2026-12-04.md`](docs/engineering/ENGINEERING_STATUS_2026-12-04.md) 为上次核对的记录，而不是最终结论。

文档只在一次开发结束、并且那份文档对应的事实真的变了时才更新。产品方向变了就更新愿景和决策日志。功能做完了就更新 PRD 的实现状态。架构变了就更新技术架构。测试结果变了就更新工程状态。开发任务做完了就更新路线图和讨论记录。不要为了让文档看起来完整而重写。完整规则在 [`HANDOFF.md`](HANDOFF.md)。

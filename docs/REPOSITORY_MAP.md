# 仓库地图

这页只回答「代码在哪里、属于哪一层、从哪里开始读」。它不代替产品档案、架构文档或源码，也不把目录存在写成能力已经上线。

## 入口和文档职责

| 入口 | 职责 |
| --- | --- |
| [README.md](../README.md) | 对外产品入口：Core Agent 的产品定义、现有能力和使用方式。 |
| [HANDOFF.md](../HANDOFF.md) | 内部开发接手：阅读顺序、决策状态、调查纪律和维护规则。 |
| [AGENTS.md](../AGENTS.md) | 编码助手约束；更深层目录里的同名文件优先。 |
| [docs/product/](product/README.md) | 已确认决策、长期愿景、1.0 要求、未决问题和当前实现的分层档案。 |
| [Issue #96](https://github.com/yeyunzhou19-cloud/LQT/issues/96) | 当前任务状态、写入权、检查点与集成候选动态索引。 |
| [开发协调规范](engineering/DEVELOPMENT_COORDINATION.md) | 多模型接力、文件范围协调、停止与恢复、集成纪律。 |
| [docs/engineering/](engineering/) | 路线图与带日期的工程快照。快照不是当前状态页，动手前必须重核源码。 |
| [docs/verification/](verification/README.md) | 隔离验证方法。不得用真实用户数据验证变更。 |

## 顶层目录

「正式产品」指随产品维护的实现，不等于每项能力已经发布；「支撑设施」指构建、部署、连接和文档设施；「开发辅助」不是独立产品入口。

| 目录 | 归属与正式程度 | 常用入口 |
| --- | --- | --- |
| `src/` | 正式产品：React 桌面与网页界面；平铺的 `*-preview.tsx` 是开发预览组件。 | `src/main.tsx`、`src/App.tsx` |
| `server/` | 正式产品：Harness、Bot 回合、工具、Runtime 和服务端 API。 | `server/index.ts`、`server/runtime/` |
| `electron/` | 正式产品：Electron 主进程、预加载桥和平台能力。 | `electron/main.mjs` |
| `shared/` | 正式产品：界面、服务端和 Runtime 共享的协议与类型。 | `shared/wire.ts`、`shared/runtime-events.ts` |
| `commercial/` | 正式产品：账号、Core Agent、目标、记忆、授权、派发、验收和公司云。 | `commercial/core-agent.mjs`、`commercial/orchestration.mjs` |
| `companion/` | 正式产品：设备配对与伴随服务。 | `companion/src/index.ts` |
| `connector/` | 支撑设施：连接器宿主与传输。 | `connector/src/host.ts` |
| `relay/` | 支撑设施：中继连接与协议处理。 | `relay/src/` |
| `cloudflare/` | 支撑设施：Cloudflare Workers；各子项目有自己的配置与测试。 | `cloudflare/composio-broker/README.md` |
| `site/` | 正式产品的网站与网页客户端，不等同于桌面 React 应用。 | `site/vite.config.js`、`site/public/` |
| `apps/docs/` | 支撑设施：独立文档站工作区。 | `apps/docs/README.md` |
| `docs/` | 产品、工程、使用、设计和验证文档；不同目录的时效性不同。 | 本页上方的「入口和文档职责」 |
| `evals/` | 开发辅助：评测运行器、样例和评分器。 | `evals/runners/run-evals.ts` |
| `scripts/` | 开发辅助与发布设施：构建、检查、测试、基准和运维脚本。 | 根 `package.json` 的 `scripts` |
| `skills/` | 产品内技能包与清单。 | 各技能的 `SKILL.md` |
| `public/` | 桌面与网页应用静态资源。 | `public/manifest.webmanifest` |
| `build/` | 打包资源与平台安装脚本，不是构建产物目录。 | `build/entitlements.mac.plist` |
| `deploy/` | 部署配置与运行手册。 | `deploy/podman/README.md` |
| `third_party/` | 第三方源码、补丁、许可证与来源记录。 | 各子目录的 README 和许可证 |
| `.github/` | GitHub 工作流、模板和代码归属。 | `.github/workflows/ci.yml` |
| `.claude/` | 编码助手配置，不属于运行时产品。 | 按文件内容使用 |
| `.oss-scanner/` | 开源安全扫描设施。 | `.oss-scanner/threat_model.md` |
| `.well-known/` | 仓库级公开声明。 | 按文件内容使用 |
| `.tmpexp/` | 开发实验与临时脚本，不是正式产品入口；不要从这里反推架构。 | 仅作历史实验材料 |

## 根目录配置怎么认

| 类别 | 文件 |
| --- | --- |
| 应用与构建 | `package.json`、`pnpm-workspace.yaml`、`vite.config.ts`、`tsconfig*.json`、`electron-builder.yml` |
| 运行与部署 | `Dockerfile`、`compose.yaml`、`.env.example`、`.dockerignore` |
| 页面入口 | `index.html`、`rail.html` 和 Vite 配置；开发预览页不是独立产品，也不代表正式导航 |
| 项目规范 | `AGENTS.md`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md` |
| 法律与来源 | `LICENSE`、`LICENSING.md`、`NOTICE`、`.gitattributes`、`.gitignore` |

## 按任务找入口

- 改长期目标、授权、验收或记忆：先读 `HANDOFF.md` 和产品档案，再看 `commercial/` 与 `server/core-dispatch.ts`；不要另造一套 Runtime。
- 改桌面界面：看 `src/`；涉及平台能力时同时看 `electron/` 和 `shared/` 的桥接协议。
- 改 Bot 回合或工具执行：看 `server/`、`shared/` 和对应验证文档。
- 改公司云、账号或网页：看 `commercial/` 与 `site/`，不要误改根 `src/` 后就认为网页客户端已同步。
- 改部署或连接器：分别看 `deploy/`、`connector/`、`relay/`、`cloudflare/`，按各自说明验证。
- 只改文档：先判断它属于对外入口、长期产品档案、当前地图，还是带日期的历史快照；不要把快照改写成实时状态。

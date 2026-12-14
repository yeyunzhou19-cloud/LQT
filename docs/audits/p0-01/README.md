# P0-01 · CI 失败证据（2026-12-14）

状态 REVIEW。依据 [#89 交接手册](https://github.com/yeyunzhou19-cloud/LQT/blob/1ed7afc1b9805138f8e8a5cdd5071899ec70d815/docs/engineering/IMPLEMENTATION_HANDOFF_2026-12-15.md) 固定样本。阶段 0 仍未通过。未本地复现的失败均为 BLOCKED，责任按下面的模块分流，未指定个人。

| 样本 | 失败作业（含一个 CI 汇总） |
| --- | ---: |
| main 推送 | 19 |
| #84 | 23 |
| #85 | 12 |
| #86 | 12 |
| main 定时 | 29 |

## 复查

1. [runs.csv](runs.csv) 给出 head SHA、时间、触发方式和运行链接。#87–89 仅核对状态。不同触发方式执行的任务范围不同，不能直接用数量变化判断回归。
2. [jobs.csv](jobs.csv) 按启动时间列出上述五次 CI 的全部 95 个失败作业。按 job 查看平台、分片、失败步骤和 GitHub 日志。全部取得日志，未归档整份控制台输出。log_hint 是截短的错误线索或步骤名。CI 的 Every required job passed 是失败的步骤名称。
3. [cases.csv](cases.csv) 按注解路径、标题和错误首行前 200 字分组。597 条文件级 failure 注解得到 150 组，其中 92 组跨运行重复。first_run 仅指样本中最早启动的相关作业所在运行。job_and_line 是作业 ID 和源码行号。另有 58 条 .github 退出码注解。用 GitHub REST 的 actions/runs/{run}/jobs、check-runs/{job}/annotations 和 actions/jobs/{job}/logs 可回查。
4. [log-only.csv](log-only.csv) 补列日志 FAIL 标题与同一作业注解标题未精确匹配的 47 组线索。取每个作业最后 40 条错误相关行，每行最多 240 字。邻近错误仅作定位，截断、平台路径和标题差异可能产生重复。未穷举全部日志用例，勿与注解数相加。

## 分流

- P0-02/03 云电脑与账户模块先查配置、额度及实例契约。例如 team-computers 返回未配置、创建返回 409。不能仅凭状态码判定归因。
- P0-04 桌面与设置模块核查 KeysPage 空节点、Midnight 色值和文案。渲染器冒烟另查 60 秒内未取得 turnStartedAt。
- P0-04 浏览器模块分别查证书主机名不匹配、密码框拒绝和流尺寸超时。保留安全校验。
- P0-04 发布与依赖模块复核 DEB 原地升级、Windows CUA 版本和 relay 生产依赖审计。汇总 CI 由各上游作业修复后再验。

## 环境

main 2aed29dc 的独立浅克隆，git fsck --no-dangling 通过。修改前工作树干净，7573 个跟踪文件无缺失，其中 companion 83 个、根目录预览 HTML 10 个。根与 relay 均有 pnpm-lock.yaml。Debian 13 x86_64，nproc 3，磁盘剩余 7.1 GiB，Node 24.22.3。默认 pnpm 11.25.0，已用 npx --yes pnpm@10.33.0 -v 核对仓库指定版本。ci.yml 指定 Node 24，失败作业日志中 55 个报告 24.22.3、35 个报告 24.23.0、5 个未提取版本。未由此推断版本因果关系。本次只核对证据，未运行产品测试。

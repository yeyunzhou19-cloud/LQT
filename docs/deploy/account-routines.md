# 例行任务跑在账号的云电脑上

笔记本合上之后，本机进程不再是例行任务的时钟。例行任务发给这台账号的美国云电脑，由那里的进程到点执行。这次不创建阿里云实例，也不调用阿里云。

## 什么时候本机不再自己跑

下面两项有一项成立，桌面进程就只负责把例行任务交出去，到点也不在本机执行。交出去失败时同样不在本机执行。

- `LINGQITU_ACCOUNT_COMPUTER_ROUTINES=1`
- 设置了 `LINGQITU_ROUTINE_CONTROL_URL`

还要有：

- `LINGQITU_ROUTINE_CONTROL_URL`：美国进程上的 `https://<美国主机>/api/account-routines`
- `LINGQITU_ROUTINE_TOKEN`：和美国进程上的同一个值。文件权限按密钥保管，不要写进仓库。
- 桌面已登录。交出去时用登录会话向深圳询问账号 id，请求体里只有例行任务本身（名称、要做的事、时间、机器人）。没有对话，没有截图。

## 美国进程

`LINGQITU_ROUTINE_TOKEN` 未设置时，`PUT /api/account-routines` 和 `GET /api/account-routines` 回答 503，什么都不存。设置之后，用同一个 bearer 替换或读取某个账号的例行任务。记录写在美国进程的状态里。

## 云电脑上的进程

这台进程才是时钟。环境：

- `LINGQITU_ROUTINE_RUNTIME=1`
- `LINGQITU_ROUTINE_CONTROL_URL`：同一个地址
- `LINGQITU_ROUTINE_TOKEN`：同一个值
- `LINGQITU_ROUTINE_ACCOUNT`：账号 id

它每隔 30 秒拉取例行任务，写入自己的例行任务表，并在这台电脑上到点执行。本机进程不代跑。

`LINGQITU_ROUTINE_RUNTIME=1` 和上面的“本机不再自己跑”同时设置时，以这个进程执行为准。

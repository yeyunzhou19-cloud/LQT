# 一账号一台电脑

默认的那一台在深圳这个进程里，用本地模拟提供方。阶段一是 Linux 加浏览器。一个账号可以配对多台桌面，仍然只有这一台。空闲休眠，有任务或打开侧栏时唤醒。例行任务由这个进程计时，不靠笔记本上的进程一直开着。注销账号时删掉这台电脑的磁盘和登录态。不采购真机，也不调用阿里云。侧栏不请求美国的 `/v1/computer/desktop`。

下面是美国备用路径，现在不作为默认。没有在阿里云上创建实例，没有注册自定义镜像，没有购买资源，也没有把下面的命令发给任何一台机器。

美国硅谷的产品名对应 ECS 地域 `us-west-1`。每个账号一台，实例名是 `lqt-` 加上账号 id 的 SHA-256 前 20 位十六进制。停机用 `StoppedMode=StopCharging`。画面端口默认 `6901`。浏览器直接打开实例的公网地址，地址的片段是深圳签的短时凭证，像素不经过深圳。

## 镜像里要有什么

基础系统是 Ubuntu 24.04，带 X11 桌面。侧栏截图沿用现有的 `DISPLAY`、`scrot`、`xdotool` 和 `ffmpeg`，所以桌面必须是 X11，不能只装一个没有显示的服务器。

镜像里要有：

- Xorg 和 XFCE，开机自动登录到一个专用桌面用户
- Firefox
- noVNC 和 websockify，监听 `6901`，只提供这一台桌面
- 阿里云助手（RunCommand 用来在实例里执行命令）
- 深圳验签用的公钥。页面从 `location.hash` 读取凭证并在实例上验签。片段不会出现在发往实例的 HTTP 请求里

登录后的欢迎文字不要写其他云厂商的名字。镜像里不要放访问密钥。

`deploy/computer/build-desktop-image.sh` 只在本地写下软件包清单。它不调用阿里云，也不创建实例或镜像。传入 `--create` 会直接退出。

## 看屏幕和点鼠标

看屏幕、决定点哪里和输入什么，由美国这台进程上的模型完成。真正的点击和输入仍走这台云电脑上已经有的电脑工具（镜像里的 xdotool，经 RunCommand）。本机桌面仍用本机的驱动。这里不另开一条控制通道。密码框不接受直接键入，登录只走浏览器里的 fill_login。

## 还要在阿里云上做、这次没做的事

按这个顺序，并且先确认再操作：

1. 在 `us-west-1` 准备专有网络、交换机，以及安全组。安全组对公网开放 `6901`，SSH 不要对公网全开。
2. 用上面的软件包做出桌面镜像，上传或注册成自定义镜像，记下镜像 id。这次仓库里没有镜像 id。
3. 选一个按量实例规格，记下规格 id。
4. 在进程环境里填上这六项，不要写进仓库：`LINGQITU_ALIYUN_ACCESS_KEY_ID`、`LINGQITU_ALIYUN_ACCESS_KEY_SECRET`、`LINGQITU_ALIYUN_IMAGE_ID`、`LINGQITU_ALIYUN_INSTANCE_TYPE`、`LINGQITU_ALIYUN_VSWITCH_ID`、`LINGQITU_ALIYUN_SECURITY_GROUP_ID`。没有设置地域时，代码默认是 `cn-hangzhou`（`https://ecs.cn-hangzhou.aliyuncs.com`）。美国备用进程若仍要用硅谷，必须自己设置 `LINGQITU_ALIYUN_REGION` 和 `LINGQITU_ALIYUN_ECS_ENDPOINT`。
5. 账号的 `turns` 大于 0 才会开机。没买额度，美国这边不会向 ECS 发请求。

现有的深圳和美国轻量应用服务器是步骤 1 的运行环境，不是这台按账号分配的桌面。不要在那两台上创建这台电脑。

# 部署 C（命令文本，尚未执行）

这份文件只给阿里云轻量「命令助手」使用。写它的时候没有登录任何一台机器，没有执行下面任何一条命令，也没有把新版本切到线上。

代码树是 `origin/main` 的 `fdee5d2`（2026-11-11 合入后的 main）。现场路径以 2026-11-11 21:28–22:09（Asia/Shanghai）第三轮只读盘点为准。汇总和明细打架时，以明细原文里的命令输出为准。

命令助手每次只贴一个代码块。表单保持：Shell、用户 root、工作目录 `/root`。没写超时的用 60 秒；写了「超时 600 秒」的，把表单超时改成 600 再执行。标准输出里如果出现密码、私钥、`.env` 内容或 WireGuard 私钥，立刻停止，不要把那段输出贴进对话。

## 还不能当成上线完成

- 美国轻量 Ubuntu-lhqe，实例 `0f2532aadfc44c6e988d53b5950ed833`，公网 `47.77.187.214`，须在 **2026-12-12 23:59:59** 前续费。
- 深圳轻量 Ubuntu-olyc，实例 `ed0c8d0e3ce1450889375537d8b3a10f`，公网 `120.79.139.144`，须在 **2026-12-21 23:59:59** 前续费。控制台有时把这一天显示成 12-22，以实例详情里的到期时间为准，取较早的那一天办理。
- 续费在轻量控制台做，不在命令助手里做。本轮盘点没有重新打开续费页。
- 未续费之前，即使后面的切换做完了，也不要把这次生产版本说成已经完成的上线。
- 切换之前必须先做完下面的备份 D，并核对压缩包只在本机、权限是 root。

命令助手入口：

- 深圳：`https://swasnext.console.aliyun.com/servers/cn-shenzhen/ed0c8d0e3ce1450889375537d8b3a10f/execute`
- 美国：`https://swasnext.console.aliyun.com/servers/us-west-1/0f2532aadfc44c6e988d53b5950ed833/execute`

## 这些事不要做

- 不要合并本文件所在的 PR，不要打安装包，不要把 `beta/` 的匿名 GetObject 打开。
- 不要新建 `mail.vgyryo.com`，不要为它加 DNS。发信域名用已经验证的 `auth.vgyryo.com`，发信地址用 `no-reply@auth.vgyryo.com`（触发邮件，状态正常）。SMTP 主机是 `smtpdm.aliyun.com`，端口 465。密码不进仓库、不进对话、不进命令文本。
- 不要改 `pay.vgyryo.com`、`register.vgyryo.com` 的函数计算自定义域名，也不要改这两条 DNS。它们仍是和 `https://vgyryo.com/api/*` 并行的入口，2026-11-11 晚上还在被调用。
- 不要删 `_acme-challenge` CNAME（指向 `vk168.top`，来源未说明）。不要给 `www` 或 `app` 加解析。不要动 `shop-api`。不要开通 Sendify，不要接受 0 元企业版 DNS。
- 官网 `vgyryo.com` 这次不发布页面。帮助页、反馈页在仓库里，不假定今晚已经在线上。
- 不要重启 `lingqitu-sz-backend`、`yryo-ai-user-api`、`yryo-gateway-g2-tls`，除非某一条命令写明了。
- 不要把 8787 或 8788 重新开到公网防火墙。不要删美国防火墙里的 UDP 51820。
- WireGuard 三个对端这次不删除。删除命令不在本文件里。

## 仓库里已经有、但还没发布到机器上的部分

`fdee5d2` 上这些已经在 main 里，本文件不为此再改代码，也不把它们发到线上：

- 邮件注册和重设密码走 `LINGQITU_PAY_SMTP_URL`、`LINGQITU_PAY_MAIL_FROM`。
- 应用内帮助是 `https://vgyryo.com/help/`（含 `#approvals`、`#passkeys`），反馈是 `https://vgyryo.com/feedback/`。
- 仓库里没有 `CLA.md`。许可和发行说明只留在仓库的 LICENSE、NOTICE，不放到官网。
- 帮助页源文件是 `site/help/index.html`，反馈页是 `site/feedback/index.html`。线上文档根这次不核对到可以覆盖的程度，所以没有发布命令。

## 现场路径（回滚就回到这里）

深圳 `lingqitu-pay`：

- 单元 `/etc/systemd/system/lingqitu-pay.service`
- drop-in：`execstart.conf`、`zz-lingqitu-entry.conf`（注释写明来自 `scripts/deploy-8787.sh`）
- 生效 ExecStart：`/usr/bin/node /opt/lingqitu-pay/server/dist/server/src/index.js`
- 基座里那个 `/opt/lingqitu-pay/server/dist/index.js` 不存在，不要把它写回去
- WorkingDirectory：`/opt/lingqitu-pay`
- 没有 EnvironmentFile。现有环境在 `/opt/lingqitu-pay/.env`（root，0600，2939 字节，2026-11-10 06:34）。不要 cat，不要覆盖。
- `SOURCE.txt`：`sha=0076dc899acb75e5ec0b9a81ed5a462d4cfe774f`，`listen=127.0.0.1:8787`，`caddy_mock=respond 404`
- 账户文件：`/opt/lingqitu-pay/data/accounts.json`（19163 字节，2026-11-11 09:16，root 0600）。新程序不读这个文件。

深圳 `lingqitu-sz-backend`：

- WorkingDirectory `/opt/lingqitu/servers/sz-backend`，ExecStart `/usr/bin/node server.mjs`
- `DATA_DIR=/var/lib/lingqitu-sz`，里面是 `state.json`（3571 字节，2026-11-09 00:41）
- 监听地址这次没打印出来。本文件不改它的绑定，也不改它的单元。

美国 `lingqitu-us-gateway`：

- 生效 WorkingDirectory：`/opt/lingqitu`
- 生效 ExecStart：`/usr/bin/node /opt/lingqitu/servers/us-gateway/dist/servers/us-gateway/index.js`
- 这是明细原文里的整行路径。不要改成 `/opt/lingqitu/dist/servers/us-gateway/index.js`。
- drop-in：`lk666.conf`、`openai.conf`、`peer-key.conf`（`EnvironmentFile=-/opt/lingqitu/.env`）、`zz-8788-entrypoint.conf`
- 盘点时 MainPID `787521`。回滚不依赖这个 PID 还在。

美国 Caddy：

- 单元 `yryo-gateway-g2-tls`，Caddy 2.11.7
- 二进制 `/opt/yryo-gateway-g2/caddy`
- 配置 `/etc/yryo-gateway-g2-tls/Caddyfile`
- `Restart=no`。改配置后要自己 `systemctl restart yryo-gateway-g2-tls`，没有一条「reload caddy」。
- `https://us.vgyryo.com` 整站反代 `127.0.0.1:8788`。新程序也只听这个地址，所以默认不改这段。
- `https://ai-gateway.vgyryo.com` 保持原样：`POST /ai/v1/request` 和列出的 legacy GET 到 `127.0.0.1:18745`；`POST /internal/v1/model/execute` 直接 403 `LEGACY_EXECUTION_DISABLED`；`@contract`（`/healthz` 和 operations 正则）到 `127.0.0.1:18744`。

WireGuard：接口 `wg0`。两个对端从未握手，一个最近握手是 2026-10-14 02:11:41 Asia/Shanghai。不要 `wg show`，那个输出可能带私钥。

## 备份 D

两台机器都做。压缩包留在本机 `/var/backups/lingqitu-d-20261111/`，不要下载到对话里，不要 cat 里面的 `.env`、账户文件或 WireGuard 配置。

### 深圳 D1（超时 600 秒）

```bash
umask 077
install -d -m 700 /var/backups/lingqitu-d-20261111
tar -C / -czf /var/backups/lingqitu-d-20261111/sz.tgz \
  opt/lingqitu-pay \
  opt/lingqitu/servers/sz-backend/server.mjs \
  var/lib/lingqitu-sz/state.json \
  etc/systemd/system/lingqitu-pay.service \
  etc/systemd/system/lingqitu-pay.service.d \
  etc/systemd/system/lingqitu-sz-backend.service \
  etc/systemd/system/lingqitu-sz-backend.service.d
sha256sum /var/backups/lingqitu-d-20261111/sz.tgz
tar -tzf /var/backups/lingqitu-d-20261111/sz.tgz | awk 'END{print NR" entries"}'
find /var/backups/lingqitu-d-20261111 -printf '%m %u %p\n'
```

停的条件：退出码不是 0，或者条目数是 0。`accounts.json`、`.env`、`SOURCE.txt`、`deploy-8787.sh` 都在 `opt/lingqitu-pay` 这棵树里。不要把条目名单贴出来。

### 美国 D1（超时 600 秒）

包含 `/opt/lingqitu`（网关目录和 `.env`）、Caddy 文件、三个单元，以及 `/etc/wireguard`（供以后回滚，不在这里打开）。

```bash
umask 077
install -d -m 700 /var/backups/lingqitu-d-20261111
tar -C / -czf /var/backups/lingqitu-d-20261111/us.tgz \
  opt/lingqitu \
  etc/yryo-gateway-g2-tls/Caddyfile \
  etc/systemd/system/lingqitu-us-gateway.service \
  etc/systemd/system/lingqitu-us-gateway.service.d \
  etc/systemd/system/yryo-ai-user-api.service \
  etc/systemd/system/yryo-gateway-g2-tls.service \
  etc/wireguard
sha256sum /var/backups/lingqitu-d-20261111/us.tgz
tar -tzf /var/backups/lingqitu-d-20261111/us.tgz | awk 'END{print NR" entries"}'
tar -tzf /var/backups/lingqitu-d-20261111/us.tgz | awk '/^etc\/wireguard\//{c++} END{print "wireguard-entries "c+0}'
find /var/backups/lingqitu-d-20261111 -printf '%m %u %p\n'
```

停的条件：退出码不是 0，`wireguard-entries` 是 0，或者条目数是 0。不要列出压缩包里的文件名。

回滚备份本身：这些 tar 只增不改。若要重做，换一个新目录名，不要覆盖 `lingqitu-d-20261111`。

## 深圳 Caddy：先读，再决定改不改

盘点没有读到深圳 Caddy 的路径，所以这里没有一份可以整文件替换的 Caddyfile。`deploy/Caddyfile` 和 `deploy/pay/Caddyfile` 是仓库里的旁路示例，不要拷到这台机器上。

`SOURCE.txt` 已经声明 pay 听 `127.0.0.1:8787`，公网 `/mock` 由 Caddy `respond 404`。只要现场和这句话一致，就不要改监听，也不要改 Caddy。

### 深圳 C0：只读（超时 600 秒）

```bash
ss -ltn | awk '$4 ~ /:(80|443|8787)$/ {print}'
systemctl list-units --type=service --all --no-legend --plain | awk 'tolower($1) ~ /caddy|gateway|lingqitu/'
python3 - << 'PY'
import os
from pathlib import Path
skip = {"node_modules", "proc", "data", "sys", "dev"}
found = []
for base in (Path("/etc"), Path("/opt"), Path("/usr/local")):
    if not base.exists():
        continue
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for name in filenames:
            if name == "Caddyfile" or name.endswith(".caddy"):
                found.append(str(Path(dirpath) / name))
print("\n".join(found) if found else "NO-CADDYFILE")
PY
```

把监听行和 Caddyfile 路径记下来。不要在这条命令里 cat 配置。

对照：

- `8787` 只出现在 `127.0.0.1:8787` 或 `[::1]:8787`：和 `SOURCE.txt` 一致，不要把 pay 从「公网监听」改成环回。
- `8787` 出现在 `0.0.0.0` 或公网地址：和 `SOURCE.txt` 不一致。停。不要在这条命令流里改单元或防火墙。把 Caddy 原文按下面的 C1 取回之后，再改这份说明。
- 找不到 Caddyfile：停。不要猜路径，不要新建 `/etc/caddy/Caddyfile`。

### 深圳 C1：只打印找到的那一份 Caddyfile

把 `CADDYFILE` 换成 C0 打印出来的路径。文件若含 `password`、`secret`、`BEGIN` 或看起来像密钥，命令会拒绝打印。

```bash
CADDYFILE=/替换成C0的路径
python3 - "$CADDYFILE" << 'PY'
import sys
from pathlib import Path
path = Path(sys.argv[1])
text = path.read_text(errors="replace")
lower = text.lower()
if any(word in lower for word in ("password", "secret", "begin openssh", "begin private")):
    sys.stderr.write("stop: file looks like it contains a secret\n")
    sys.exit(2)
sys.stdout.write(text)
if not text.endswith("\n"):
    sys.stdout.write("\n")
PY
cp -a "$CADDYFILE" /var/backups/lingqitu-d-20261111/Caddyfile
sha256sum "$CADDYFILE" /var/backups/lingqitu-d-20261111/Caddyfile
```

读完之后只做判断，不要手改：

- 已经有 `/mock` 的 `respond 404`，并且没有把 `/mock` 反代到 8787：不改 Caddy。这是预期结果。
- `/mock` 仍被反代到账号服务：停。不要套用任何片段。把这一段原文留在命令结果里，等说明改过再动。
- 文件里有 `http://120.79.139.144` 或 `www.vgyryo.com`：记下来，本文件不提供删除或改写命令。不要先去 DNS 加 `www`。
- `lingqitu-sz-backend` 的端口和 Caddy 的对应关系：只记录，不改 `server.mjs`，不改 `port.conf`，不把进程绑到 `127.0.0.1`。

若将来确认必须改 `/mock`，唯一允许的插法是在已经备份的那份文件里、在匹配到的反代之前加上下面这个片段，然后用 C0 里看到的那个 Caddy 单元做校验和重启。现在不要执行。

```caddyfile
handle /mock* {
	respond 404
}
```

这段的回滚是：

```bash
CADDYFILE=/替换成C0的路径
cp -a /var/backups/lingqitu-d-20261111/Caddyfile "$CADDYFILE"
systemctl restart 替换成C0看到的Caddy单元名
```

单元名没从 C0 确认之前，不要重启任何服务。

### 深圳 C2：核对 /mock，不改文件

Caddy 若在本机 443 上，用这条看状态码。失败或不是 Caddy 在听，就停，不要改。

```bash
curl -skI --max-time 5 https://127.0.0.1/mock -H 'Host: vgyryo.com' | awk 'BEGIN{c=0} {print; c++; if (c==15) exit}'
```

状态码已经是 404：结束深圳 Caddy 这一节，后面的安装不要再动 Caddy。

## 美国 Caddy：默认不改

`us.vgyryo.com` 已经把全部请求转到 `127.0.0.1:8788`。新程序同样只听 `127.0.0.1:8788`。不要重排那个未缩进的 `us.vgyryo.com` 块，不要改 `ai-gateway` 的匹配器、`18744` 或 `18745`。

### 美国 C0：只核对

```bash
awk 'BEGIN{p=0} /us\.vgyryo\.com/{p=1} p && /reverse_proxy/{print; p=0}' /etc/yryo-gateway-g2-tls/Caddyfile
/opt/yryo-gateway-g2/caddy validate --config /etc/yryo-gateway-g2-tls/Caddyfile --adapter caddyfile
```

第一行应包含 `127.0.0.1:8788`。校验应成功。任一失败就停，不要编辑这个文件。

没有第二步。不要 `systemctl restart yryo-gateway-g2-tls`。

如果以后有人改坏了这份文件，回滚是恢复 D 的副本再重启这个单元（`Restart=no`，所以必须显式重启）：

```bash
cp -a /var/backups/lingqitu-d-20261111/us.tgz /root/us-caddy-restore.tgz
install -d -m 700 /root/caddy-restore
tar -xzf /root/us-caddy-restore.tgz -C /root/caddy-restore etc/yryo-gateway-g2-tls/Caddyfile
cp -a /root/caddy-restore/etc/yryo-gateway-g2-tls/Caddyfile /etc/yryo-gateway-g2-tls/Caddyfile
/opt/yryo-gateway-g2/caddy validate --config /etc/yryo-gateway-g2-tls/Caddyfile --adapter caddyfile
systemctl restart yryo-gateway-g2-tls
rm -rf /root/caddy-restore /root/us-caddy-restore.tgz
```

这条只在 Caddy 已经被改过、需要撤回时执行。现在不要执行。

## WireGuard：不删除

三个对端留在 `wg0` 上。备份 D 的 `us.tgz` 里已经有 `/etc/wireguard`。删除不在本文件中。将来真要删，先确认下面的回滚材料还在，再另写删除步骤。

只检查备份里有配置，不解开到现网目录：

```bash
tar -tzf /var/backups/lingqitu-d-20261111/us.tgz | awk '/^etc\/wireguard\//{c++} END{print "wireguard-entries "c+0}'
```

`wireguard-entries` 为 0 就停，不要动 WireGuard。

将来已经误删之后的恢复（现在不要执行）：

```bash
install -d -m 700 /root/wg-restore
tar -xzf /var/backups/lingqitu-d-20261111/us.tgz -C /root/wg-restore etc/wireguard
systemctl stop wg-quick@wg0
cp -a /etc/wireguard /etc/wireguard.before-restore
cp -a /root/wg-restore/etc/wireguard/. /etc/wireguard/
systemctl start wg-quick@wg0
rm -rf /root/wg-restore
```

不要把恢复出来的文件 cat 到命令助手输出里。

## 安装新代码，先在备用端口试

新代码放在现网目录旁边，不覆盖 `/opt/lingqitu-pay`，不覆盖 `/opt/lingqitu`，不把 `LINGQITU_PAY_STATE` 指到 `accounts.json`。

在已经有仓库的机器上打包，不要在服务器上用 GitHub 令牌：

```bash
git archive --format=tar.gz --output=lingqitu-fdee5d2.tgz fdee5d2 commercial
```

把 `lingqitu-fdee5d2.tgz` 上传到两台机器的 `/root/lingqitu-fdee5d2.tgz`。两台用同一个包。

### 深圳 S1：解开并看 Node

```bash
node -v
/usr/bin/node -v
test "$(node -v)" = "$(/usr/bin/node -v)" || { echo 'stop: node and /usr/bin/node differ'; exit 1; }
case $(/usr/bin/node -v) in v22.*) ;; *) echo 'stop: need Node 22 at /usr/bin/node'; exit 1 ;; esac
rm -rf /opt/lingqitu-pay-next/fdee5d2
install -d -m 755 /opt/lingqitu-pay-next/fdee5d2
tar -xzf /root/lingqitu-fdee5d2.tgz -C /opt/lingqitu-pay-next/fdee5d2
test -f /opt/lingqitu-pay-next/fdee5d2/commercial/pay/server.mjs
echo pay-tree-ok
```

`node -v` 不是 v22 就停。现网 `SOURCE.txt` 记录的构建版本是 v22.23.4，那是打包时的 Node，和这台机器的 `/usr/bin/node` 不一定相同。

### 深圳 S2：备用端口试跑

试跑用临时密钥和临时状态，不读现网 `.env`，不发信。退出后删掉临时目录。`/api/health` 在邮件变量没设时返回 `mail:false`。

```bash
rm -rf /root/lingqitu-smoke
install -d -m 700 /root/lingqitu-smoke
node /opt/lingqitu-pay-next/fdee5d2/commercial/keys.mjs shenzhen /root/lingqitu-smoke/pay.env > /root/lingqitu-smoke/out-sz.txt
node /opt/lingqitu-pay-next/fdee5d2/commercial/keys.mjs us /root/lingqitu-smoke/us.env > /root/lingqitu-smoke/out-us.txt
grep '^LINGQITU_USAGE_VERIFY_KEY=' /root/lingqitu-smoke/out-us.txt >> /root/lingqitu-smoke/pay.env
chmod 600 /root/lingqitu-smoke/pay.env
printf '%s\n' 'LINGQITU_PAY_PORT=8797' 'LINGQITU_PAY_STATE=/root/lingqitu-smoke/state.json' >> /root/lingqitu-smoke/pay.env
set -a
. /root/lingqitu-smoke/pay.env
set +a
node /opt/lingqitu-pay-next/fdee5d2/commercial/pay/server.mjs > /root/lingqitu-smoke/pay.log 2>&1 &
echo $! > /root/lingqitu-smoke/pay.pid
sleep 1
curl -fsS http://127.0.0.1:8797/api/health
echo
kill "$(cat /root/lingqitu-smoke/pay.pid)"
wait "$(cat /root/lingqitu-smoke/pay.pid)" || true
rm -rf /root/lingqitu-smoke
ss -ltn | awk '$4 ~ /:8787$/ {print}'
```

健康检查应是 `{"ok":true,"mail":false}`。最后一行应仍是现网的 `127.0.0.1:8787`（或 `[::1]:8787`）。8787 消失，或健康检查不是这一句：停，不要做切换。这条命令的输出里不应有密钥；`keys.mjs` 的公钥行被重定向进了随后删除的临时目录。

### 美国 S1：解开

```bash
node -v
/usr/bin/node -v
test "$(node -v)" = "$(/usr/bin/node -v)" || { echo 'stop: node and /usr/bin/node differ'; exit 1; }
case $(/usr/bin/node -v) in v22.*) ;; *) echo 'stop: need Node 22 at /usr/bin/node'; exit 1 ;; esac
rm -rf /opt/lingqitu-us-next/fdee5d2
install -d -m 755 /opt/lingqitu-us-next/fdee5d2
tar -xzf /root/lingqitu-fdee5d2.tgz -C /opt/lingqitu-us-next/fdee5d2
test -f /opt/lingqitu-us-next/fdee5d2/commercial/us/server.mjs
echo us-tree-ok
```

### 美国 S2：写入入口脚本

现网 drop-in 用的名字是 `LK666_API_KEY`、`LK666_BASE_URL`。新程序读 `LINGQITU_LK666_KEY`、`LINGQITU_LK666_URL`。这个脚本只做改名，不打印变量值。新程序不读 `OPENAI_BASE_URL`，也不读 `LK666_FALLBACK_BASE_URL`：切换之后补全请求走 `https://api.openai.com/v1/chat/completions`。这和现网可能使用的 `OPENAI_BASE_URL` 不是同一条路。未确认可以直连之前，不要做后面的切换。

```bash
cat > /opt/lingqitu-us-next/fdee5d2/us-entrypoint.sh << 'EOF'
#!/bin/sh
set -eu
if [ -z "${LINGQITU_LK666_URL:-}" ] && [ -n "${LK666_BASE_URL:-}" ]; then
  LINGQITU_LK666_URL=$LK666_BASE_URL
  export LINGQITU_LK666_URL
fi
if [ -z "${LINGQITU_LK666_KEY:-}" ] && [ -n "${LK666_API_KEY:-}" ]; then
  LINGQITU_LK666_KEY=$LK666_API_KEY
  export LINGQITU_LK666_KEY
fi
export LINGQITU_US_PORT="${LINGQITU_US_PORT:-8788}"
exec /usr/bin/node /opt/lingqitu-us-next/fdee5d2/commercial/us/server.mjs
EOF
chmod 755 /opt/lingqitu-us-next/fdee5d2/us-entrypoint.sh
```

### 美国 S3：备用端口试跑

用假的模型名和假的密钥，只打健康检查，不发起补全。

```bash
rm -rf /root/lingqitu-smoke
install -d -m 700 /root/lingqitu-smoke
node /opt/lingqitu-us-next/fdee5d2/commercial/keys.mjs us /root/lingqitu-smoke/us.env > /root/lingqitu-smoke/out-us.txt
node /opt/lingqitu-us-next/fdee5d2/commercial/keys.mjs shenzhen /root/lingqitu-smoke/sz.env > /root/lingqitu-smoke/out-sz.txt
grep '^LINGQITU_PASS_VERIFY_KEY=' /root/lingqitu-smoke/out-sz.txt >> /root/lingqitu-smoke/us.env
chmod 600 /root/lingqitu-smoke/us.env
cat >> /root/lingqitu-smoke/us.env << 'EOF'
LINGQITU_US_PORT=8798
LINGQITU_US_STATE=/root/lingqitu-smoke/state.json
LINGQITU_PAY_ORIGIN=https://vgyryo.com
OPENAI_API_KEY=smoke
OPENAI_MODEL=smoke
EOF
set -a
. /root/lingqitu-smoke/us.env
set +a
/opt/lingqitu-us-next/fdee5d2/us-entrypoint.sh > /root/lingqitu-smoke/us.log 2>&1 &
echo $! > /root/lingqitu-smoke/us.pid
sleep 1
curl -fsS http://127.0.0.1:8798/api/health
echo
kill "$(cat /root/lingqitu-smoke/us.pid)"
wait "$(cat /root/lingqitu-smoke/us.pid)" || true
rm -rf /root/lingqitu-smoke
ss -ltn | awk '$4 ~ /:8788$/ {print}'
```

健康检查应是 `{"ok":true}`。8788 应仍由现网进程占用。失败就停。

## 邮件变量

只在准备切换、并且备用端口试跑已经通过之后填写。填写地点是深圳新环境文件 `/etc/lingqitu/pay.env`，不是现网的 `/opt/lingqitu-pay/.env`。现网单元没有 EnvironmentFile，回滚去掉新 drop-in 之后，旧进程不会读这个新文件。

变量名：

- `LINGQITU_PAY_SMTP_URL`
- `LINGQITU_PAY_MAIL_FROM`

`LINGQITU_PAY_MAIL_FROM` 的值是 `no-reply@auth.vgyryo.com`。URL 的用户名是同一地址做百分号编码（`@` 写成 `%40`），主机 `smtpdm.aliyun.com`，端口 `465`，方案 `smtps`。密码只放在本机文件里。

### 深圳 M1

先把 SMTP 密码上传成 `/root/lingqitu-smtp-password`，权限 600，文件里只有密码一行。不要把密码写进命令助手的命令框。

然后才执行：

```bash
test -f /etc/lingqitu/pay.env
python3 - << 'PY'
import os
import urllib.parse
from pathlib import Path
src = Path("/root/lingqitu-smtp-password")
pw = src.read_text().strip()
if not pw:
    raise SystemExit("stop: empty smtp password file")
user = urllib.parse.quote("no-reply@auth.vgyryo.com", safe="")
secret = urllib.parse.quote(pw, safe="")
url = f"smtps://{user}:{secret}@smtpdm.aliyun.com:465"
env = Path("/etc/lingqitu/pay.env")
rows = [row for row in env.read_text().splitlines() if not row.startswith("LINGQITU_PAY_SMTP_URL=") and not row.startswith("LINGQITU_PAY_MAIL_FROM=")]
rows.append(f"LINGQITU_PAY_SMTP_URL={url}")
rows.append("LINGQITU_PAY_MAIL_FROM=no-reply@auth.vgyryo.com")
env.write_text("\n".join(rows) + "\n")
os.chmod(env, 0o600)
src.unlink()
print("wrote LINGQITU_PAY_SMTP_URL and LINGQITU_PAY_MAIL_FROM; password file removed")
PY
```

标准输出只有这一句。不要 `cat /etc/lingqitu/pay.env`。

这时还没有切换。`/api/health` 要等切换到新进程之后才会变成 `"mail":true`。健康检查为真只说明两个变量都被读到了，不表示已经发出一封信。不要为了验证去调用发信接口。

## 正式密钥

试跑用过的密钥已经删掉。正式密钥在两台机器上各生成一次，私钥留在本机环境文件，公钥那一行用你们现有的内部通道拷到对端。不要贴进对话。

顺序：先有两边的环境文件骨架，再生成密钥，再互拷公钥，最后才允许切换。

### 深圳 K1

```bash
install -d -m 700 /etc/lingqitu /var/lib/lingqitu
test -f /var/backups/lingqitu-d-20261111/sz.tgz
if [ -e /etc/lingqitu/pay.env ]; then
  echo 'stop: /etc/lingqitu/pay.env already exists'
  exit 1
fi
cat > /etc/lingqitu/pay.env << 'EOF'
LINGQITU_PAY_PORT=8787
LINGQITU_PAY_STATE=/var/lib/lingqitu/pay-state.json
EOF
chmod 600 /etc/lingqitu/pay.env
node /opt/lingqitu-pay-next/fdee5d2/commercial/keys.mjs shenzhen /etc/lingqitu/pay.env > /root/lingqitu-pass-verify.txt
chmod 600 /root/lingqitu-pass-verify.txt
grep -c '^LINGQITU_PASS_VERIFY_KEY=' /root/lingqitu-pass-verify.txt
```

应打印 `1`。把 `/root/lingqitu-pass-verify.txt` 拷到美国机器的同名路径。不要 cat。

`LINGQITU_PAY_STATE` 是新文件 `/var/lib/lingqitu/pay-state.json`。它不是 `accounts.json`。不要把这两行合成一个路径。

### 美国 K1

模型名先写成 `/root/lingqitu-openai-model`，文件里只有模型 id 一行，权限 600。本文件不指定模型 id。不知道现网在用哪一个就停，不要猜。

```bash
install -d -m 700 /etc/lingqitu /var/lib/lingqitu
test -f /var/backups/lingqitu-d-20261111/us.tgz
test -f /root/lingqitu-pass-verify.txt
test -f /root/lingqitu-openai-model
if [ -e /etc/lingqitu/us.env ]; then
  echo 'stop: /etc/lingqitu/us.env already exists'
  exit 1
fi
python3 - << 'PY'
from pathlib import Path
model = Path("/root/lingqitu-openai-model").read_text().strip()
if not model or any(ch.isspace() for ch in model):
    raise SystemExit("stop: model file empty or has whitespace")
peer = [line for line in Path("/root/lingqitu-pass-verify.txt").read_text().splitlines() if line.startswith("LINGQITU_PASS_VERIFY_KEY=")]
if len(peer) != 1:
    raise SystemExit("stop: pass verify line missing")
body = "\n".join([
    "LINGQITU_US_PORT=8788",
    "LINGQITU_US_STATE=/var/lib/lingqitu/us-state.json",
    "LINGQITU_PAY_ORIGIN=https://vgyryo.com",
    f"OPENAI_MODEL={model}",
    peer[0],
    "",
])
path = Path("/etc/lingqitu/us.env")
path.write_text(body)
path.chmod(0o600)
print("wrote us.env names: LINGQITU_US_PORT LINGQITU_US_STATE LINGQITU_PAY_ORIGIN OPENAI_MODEL LINGQITU_PASS_VERIFY_KEY")
PY
node /opt/lingqitu-us-next/fdee5d2/commercial/keys.mjs us /etc/lingqitu/us.env > /root/lingqitu-usage-verify.txt
chmod 600 /root/lingqitu-usage-verify.txt
grep -c '^LINGQITU_USAGE_VERIFY_KEY=' /root/lingqitu-usage-verify.txt
```

应打印 `1`。把 `/root/lingqitu-usage-verify.txt` 拷回深圳的同名路径。`OPENAI_API_KEY` 仍由现网 `openai.conf` 注入，不要写进这个文件，也不要打印。

### 深圳 K2：写入美国公钥

在 M1 之前或之后都可以，只要切换前这两行都在。

```bash
python3 - << 'PY'
from pathlib import Path
rows = [line for line in Path("/root/lingqitu-usage-verify.txt").read_text().splitlines() if line.startswith("LINGQITU_USAGE_VERIFY_KEY=")]
if len(rows) != 1:
    raise SystemExit("stop: usage verify line missing")
env = Path("/etc/lingqitu/pay.env")
kept = [line for line in env.read_text().splitlines() if not line.startswith("LINGQITU_USAGE_VERIFY_KEY=")]
kept.append(rows[0])
env.write_text("\n".join(kept) + "\n")
env.chmod(0o600)
print("appended LINGQITU_USAGE_VERIFY_KEY")
PY
```

然后做深圳 M1。不要 cat 环境文件。

## 切换

这一节会让现网账号接口改走新程序。新程序不读取 `/opt/lingqitu-pay/data/accounts.json`，也不读取里面的订单。切换之后，现网那份账户文件还在磁盘上，但新进程不用它。本文件没有迁移命令。未单独决定如何处理这份账户文件之前，不要创建确认文件。

新程序的套餐接口仍标明不收款。它不会接过函数计算上 `pay.vgyryo.com` 的支付。

确认文件是人为创建的，命令本身不会创建它。两台机器都要有，内容至少包括下面三行（续费还没做就写 `not-yet`，不要写成已经完成）：

```text
renewal-us-before-2026-12-12: yes
renewal-sz-before-2026-12-21: not-yet
accounts-json: left-in-place
```

`accounts-json` 只允许 `left-in-place`。续费两行在两台都还是 `not-yet` 时，脚本仍可切换，但会打印「上线未完成」。不要把那个结果当成上线完成。

### 深圳 X1

```bash
test -f /root/lingqitu-cutover-confirmed || { echo 'stop: cutover not confirmed'; exit 1; }
grep -q '^accounts-json: left-in-place$' /root/lingqitu-cutover-confirmed || { echo 'stop: accounts.json decision missing'; exit 1; }
grep -E '^renewal-(us|sz)-' /root/lingqitu-cutover-confirmed
if grep -q 'not-yet' /root/lingqitu-cutover-confirmed; then echo '上线未完成：实例尚未续费'; fi
python3 - << 'PY'
from pathlib import Path
text = Path("/etc/lingqitu/pay.env").read_text()
need = [
    "LINGQITU_PAY_PORT=8787",
    "LINGQITU_PAY_STATE=/var/lib/lingqitu/pay-state.json",
    "LINGQITU_PASS_SIGNING_KEY=",
    "LINGQITU_USAGE_VERIFY_KEY=",
    "LINGQITU_PAY_SMTP_URL=smtps://",
    "LINGQITU_PAY_MAIL_FROM=no-reply@auth.vgyryo.com",
]
for item in need:
    if item not in text:
        raise SystemExit(f"stop: missing {item.split('=', 1)[0]}")
if "accounts.json" in text:
    raise SystemExit("stop: state path points at accounts.json")
print("pay env names present")
PY
install -d -m 755 /etc/systemd/system/lingqitu-pay.service.d
cat > /etc/systemd/system/lingqitu-pay.service.d/zz-lingqitu-next.conf << 'EOF'
[Service]
WorkingDirectory=/opt/lingqitu-pay-next/fdee5d2
ExecStart=
ExecStart=/usr/bin/node /opt/lingqitu-pay-next/fdee5d2/commercial/pay/server.mjs
EnvironmentFile=/etc/lingqitu/pay.env
EOF
systemctl daemon-reload
systemctl restart lingqitu-pay
systemctl is-active lingqitu-pay
curl -fsS http://127.0.0.1:8787/api/health
echo
tr '\0' ' ' < /proc/$(systemctl show -p MainPID --value lingqitu-pay)/cmdline
echo
ss -ltn | awk '$4 ~ /:8787$/ {print}'
```

通过的样子：单元 active，健康检查是 `{"ok":true,"mail":true}`，命令行含 `commercial/pay/server.mjs`，监听仍是 `127.0.0.1:8787`。

任一失败：立刻做深圳 R1，不要继续美国切换。

### 美国 X1

深圳 X1 通过之后再做。现有 `lk666.conf`、`openai.conf`、`peer-key.conf` 留着。`peer-key.conf` 仍会读 `/opt/lingqitu/.env`。新的 `/etc/lingqitu/us.env` 排在它后面，同名变量以新文件为准。不要 cat `.env`。新 drop-in 名字排在 `zz-8788-entrypoint.conf` 后面，所以会盖过入口，回滚时删掉即可。

```bash
test -f /root/lingqitu-cutover-confirmed || { echo 'stop: cutover not confirmed'; exit 1; }
grep -q '^accounts-json: left-in-place$' /root/lingqitu-cutover-confirmed || { echo 'stop: accounts.json decision missing'; exit 1; }
if grep -q 'not-yet' /root/lingqitu-cutover-confirmed; then echo '上线未完成：实例尚未续费'; fi
python3 - << 'PY'
from pathlib import Path
text = Path("/etc/lingqitu/us.env").read_text()
need = ["LINGQITU_US_PORT=8788", "LINGQITU_US_STATE=", "LINGQITU_PAY_ORIGIN=https://vgyryo.com", "OPENAI_MODEL=", "LINGQITU_PASS_VERIFY_KEY=", "LINGQITU_USAGE_SIGNING_KEY="]
for item in need:
    if item not in text:
        raise SystemExit(f"stop: missing {item.split('=', 1)[0]}")
print("us env names present")
PY
install -d -m 755 /etc/systemd/system/lingqitu-us-gateway.service.d
cat > /etc/systemd/system/lingqitu-us-gateway.service.d/zz-lingqitu-next.conf << 'EOF'
[Service]
WorkingDirectory=/opt/lingqitu-us-next/fdee5d2
ExecStart=
ExecStart=/opt/lingqitu-us-next/fdee5d2/us-entrypoint.sh
EnvironmentFile=/etc/lingqitu/us.env
EOF
systemctl daemon-reload
systemctl restart lingqitu-us-gateway
systemctl is-active lingqitu-us-gateway
curl -fsS http://127.0.0.1:8788/api/health
echo
tr '\0' ' ' < /proc/$(systemctl show -p MainPID --value lingqitu-us-gateway)/cmdline
echo
ss -ltn | awk '$4 ~ /:8788$/ {print}'
```

通过的样子：单元 active，健康检查 `{"ok":true}`，命令行含 `us-entrypoint.sh`，监听是 `127.0.0.1:8788`。Caddy 不用改。

失败：做美国 R1。若深圳也要退回，再做深圳 R1。切换期间在新状态文件里注册的账户，退回旧程序后不在 `accounts.json` 里。不要删 `/var/lib/lingqitu/pay-state.json`。

## 回滚

### 深圳 R1

删掉新 drop-in，旧的 `execstart.conf` 和 `zz-lingqitu-entry.conf` 还在，生效入口回到 `server/dist/server/src/index.js`。不删除 `/opt/lingqitu-pay`、`.env` 或 `accounts.json`。

```bash
rm -f /etc/systemd/system/lingqitu-pay.service.d/zz-lingqitu-next.conf
systemctl daemon-reload
systemctl restart lingqitu-pay
systemctl is-active lingqitu-pay
tr '\0' ' ' < /proc/$(systemctl show -p MainPID --value lingqitu-pay)/cmdline
echo
ss -ltn | awk '$4 ~ /:8787$/ {print}'
```

命令行应含 `/opt/lingqitu-pay/server/dist/server/src/index.js`。旧程序没有本文件约定的 `/api/health`，不要用健康检查的 JSON 判断回滚是否成功。

### 美国 R1

```bash
rm -f /etc/systemd/system/lingqitu-us-gateway.service.d/zz-lingqitu-next.conf
systemctl daemon-reload
systemctl restart lingqitu-us-gateway
systemctl is-active lingqitu-us-gateway
tr '\0' ' ' < /proc/$(systemctl show -p MainPID --value lingqitu-us-gateway)/cmdline
echo
ss -ltn | awk '$4 ~ /:8788$/ {print}'
```

命令行应含 `/opt/lingqitu/servers/us-gateway/dist/servers/us-gateway/index.js`，工作目录仍是单元里的 `/opt/lingqitu`。不要用 `/api/health` 判断旧程序。

### 环境文件

回滚不删除 `/etc/lingqitu/pay.env` 和 `/etc/lingqitu/us.env`，这样密钥还在，便于再次切换。若要作废，先确认没有单元再引用它们，再 `shred` 或 `rm`。不要把内容打印出来。

## 做完时的记录

命令助手里留下每条命令的退出码即可。需要记下来的只有：备份 sha256、C0 的监听行和 Caddy 路径、`/mock` 的状态码、两台 `node -v`、试跑健康检查原文、有没有创建确认文件、有没有执行 X1。不要附上环境文件、账户文件或 WireGuard 配置。

# 测试结果

日期：2026-12-29。Node 24.24.0。未跑完整 `pnpm test`。

## 本轮通过

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run src/components/ProIntroduction.test.ts` | 5/5。含桌面 offer 返回 unsupported signed-out 时设置页仍能打开。 |
| `node --test --test-name-pattern "no Cloud address" electron/cloud-account.node-test.mjs` | 1/1。无 Cloud 地址时 `offer()` 返回 `null`。 |
| `pnpm exec vitest run src/components/FilesView.test.ts src/components/SidebarNewRoomPanel.ime.test.ts src/components/ProIntroduction.test.ts` | 33/33。 |

## 设置崩溃

已确认：无 Cloud 地址时，桌面 offer 调用返回 `{"outcome":"unsupported","state":{"status":"signed-out"}}`。简易设置的 `CloudPlanRow` 读取 `offer.plans.length`，抛出 `Cannot read properties of undefined (reading 'length')`。页面边界显示「此页面出错了。」

修复后：非套餐目录的 offer 当作没有套餐列表。`ProIntroduction` 只在 `plans` 是数组时读长度。无 Cloud 地址的客户端 `offer()` 返回 `null`。

隔离预览没有 `window.ogb.cloudAccount`，所以预览里打不开这条桌面崩溃路径。回归测试模拟了那份 IPC 结果。安装后的桌面版尚未在本轮重装验收。

## 支付

`commercial/pay/server.mjs` 里 `PAYMENTS_OPEN` 仍是 `false`。没有改套餐价格，没有打开生产收款。

## 未跑

- 完整 `pnpm test`
- 安装后的 Windows / macOS 桌面验收
- 真实付款与真实模型

# 独立 Node 运行入口说明

- 版本：Node.js v24.21.0，Windows x64。
- 可执行文件官方 SHA-256：`ba4e6d110e8c1592a1ecd390f6b05f3da124b13871a5be62b341a07a853c6c32`
- 文件大小：93,580,104 字节。
- 官方校验清单：https://nodejs.org/dist/v24.21.0/SHASUMS256.txt
- 官方文件地址：https://nodejs.org/dist/v24.21.0/win-x64/node.exe

复测由独立 `node.exe` 启动 Vitest，原测试启动器因此使用同一独立入口派生隔离服务。未修改生产代码、测试逻辑、断言、项目配置、依赖或锁文件。

可执行文件本身不纳入公开检查点，可由上述固定版本地址重新获取并按 SHA-256 核验。

# 005 · MyGo 反复请求 WebCrypto 钥匙串授权

**现场。** 2026-12-28，本地 v0.1.18。CUA 只读观察到 SecurityAgent 显示 `Mygorca WebCrypto Master Key`。12:58:48–13:01:02，`securityd` 记录了 25 个不同的 `kcacl` 请求，其中 24 次获准。首次请求早于 `orcad` 启动，请求方身份未确认。其余 24 次均与同一组旧 `cdhash` 分区不匹配；本地签名无 Team ID。

**定位。** `sample` 捕获了从 IndexedDB 结果反序列化到钥匙串查询的调用链：`JSIDBRequest::result` → `deserializeIDBValueToJSValue` → `Document::unwrapCryptoKey` → `getWebCryptoMasterKey` → `SecItemCopyMatching`。应用日志未见反复重启，也没有证据将请求归因于 AI 或 `gh`。

**修正。** 在 `ed4530e18b5` 基础上，`initWebDeviceKeySupport` 去掉额外的持久化探测，`createMygoDeviceCredential` 改为注册前验证实际写入的密钥。MyGo 在同一页面内按配对复用设备密钥加载，拒绝授权后不自动重试，撤销或更换配对时使旧加载结果失效。原配对直接沿用旧记录；新配对通过 `mygoKeyByRevision` 隔离存储，不解密旧密钥。注册提交期间的重连等待同一笔事务；普通断线复用已加载的密钥。撤销时直接清理对应配对和记录。升级后系统仍可能要求授权。

**验证。** `pnpm test src/renderer/src/web/runtime/security/web-runtime-credential-source.test.ts --maxWorkers=2` 覆盖并发、拒绝、撤销与切换配对。隔离模拟 IndexedDB，使用真实 Ed25519 签名，启动预检加 24 条并发连接和 24 次重连合计读取一次；拒绝读取后，24 条连接也只触发一次读取。模拟旧记录损坏时，重新配对未读取旧密钥，重启后成功加载新配对。未在真实钥匙串上操作或验证升级弹窗数。下次在隔离 Mac 上手动核对自签名版本升级后的系统请求与调用栈，区分宿主恢复和设备认证。

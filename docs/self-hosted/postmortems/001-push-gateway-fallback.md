# 001 · 自托管 Push 网关防回落

**风险，不是外联事故记录。** `3fac3e27673` 的解析器在环境变量和已保存配置都未提供有效网关时返回 `https://push.onorca.dev`。这条默认路径不能用于自托管。代码差异不能证明曾发送请求或泄露数据。

**修正。** `a4cc727c505` 在 [resolvePushGatewayOrigin](../../../src/main/runtime/push/push-gateway-origin.ts) 增加 `ORCA_SELF_HOSTED=1` 分支。优先取非空的 `ORCA_PUSH_GATEWAY_URL`；只有它为空、已启用保存配置且未设置 `ORCA_RELAY_URL` 时才取保存值。候选值缺失、指向官方域名或不符合 [HTTPS origin 校验](../../../src/shared/network/cloud-service-url.ts) 时返回空字符串。[DesktopPushService.create](../../../src/main/runtime/push/desktop-push-service.ts) 收到空地址就返回 `null`，不创建客户端。

```sh
git diff 3fac3e27673 a4cc727c505 -- src/main/runtime/push/push-gateway-origin.ts
```

**下次验证。** 按 [seams.md](../seams.md) 的 Push 条目检查无配置、无效地址、官方域名和有效私有网关；另查 Relay 覆盖时是否误用旧网关。[网关选择回归](../../../src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.test.ts) 覆盖上述分支，[配置单测](../../../src/shared/settings/custom-cloud-server.test.ts) 检查输入格式，[启动出站探针](../../../tests/e2e/remote/relay/headless-egress.ts) 观察启动流量。这些检查都不能代替触发通知时对实际目标的核查。

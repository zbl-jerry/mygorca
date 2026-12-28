# Mygorca 自托管复盘

排障、合并上游或改动自托管边界前，先按症状、路径或符号检索本目录和相关 Git 历史，再对照 [seams.md](../seams.md) 的契约与回归场景核查当前源码。复盘解释为什么要查，不替代清单或本次验收。

- [001 · Push 网关防回落](001-push-gateway-fallback.md)（风险防护）：`resolvePushGatewayOrigin`、空配置、官方域名。
- [002 · 合并后的 mobile 导入与 controller](002-mobile-merge.md)（已定位修正）：`distribution`、`MobileSessionSheetsController`。
- [003 · CI 与 Release 取消排查](003-ci-release-cancellation.md)（根因未确认）：`cancel-in-progress`、并发组、runner。
- [004 · 无头宿主误注册上游更新器](004-host-updater.md)（风险防护）：`configureOrcadRemoteUpdaterForLaunch`、Linux x64、手动升级。
- [005 · MyGo 反复请求 WebCrypto 钥匙串授权](005-webcrypto-keychain.md)（隔离验证，实机升级待查）：`kcacl`、`getWebCryptoMasterKey`、设备密钥加载。

## 记录规则

- 同一问题有新证据时补原文。新增复盘用 `NNN-英文短名.md`，取最大编号加一，至少三位，不补空号、不复用。合入前复查目标分支和工作区；撞号只顺延自己的新文并同步索引，不改已有编号。
- 写明现象或风险、提交与源码证据、已知修正或待查项、下次验证入口。区分已证实的事实与假设；没有运行记录就不写通过，脱敏后再引用日志。
- 选用下列入口时遵守[仓库检查规则](../../../AGENTS.md#checks)，设置 `ORCA_BACKGROUND_LAUNCH=1`。本文各篇的只读命令均从仓库根目录执行。

## 验证入口

[上游差异脚本](../../../config/scripts/mygorca/upstream-changes.mjs) 读取 `seams.md` 中的路径和符号，标出需复核的改动。[Mygorca CI](../../../.github/workflows/mygorca-ci.yml) 做快速检查；[Mygorca verification](../../../.github/workflows/mygorca-verify.yml) 包含打包和无头验证。按受影响场景选取检查，不把差异报告当作通过记录，也不为排障触发 [Release](../../../.github/workflows/mygorca-release.yml) 发布。

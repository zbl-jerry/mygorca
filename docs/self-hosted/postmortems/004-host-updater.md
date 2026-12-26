# 004 · 无头宿主误注册上游更新器

**风险。** 在 `253ac4523e0`，以 Linux x64、`supervisorOwned: true`、`managed: false` 和可写的独立 Bun 安装目录复现：即便 `ORCA_SELF_HOSTED=1`，启动检查仍会注册更新器。注册意味着后续检查可以使用[上游发布源](../../../src/main/orcad/updates/orcad-release-source.ts)，不代表已发生下载或替换。普通 macOS 启动不满足这些条件，单测它会漏掉问题。

**修正。** [启动检查](../../../src/main/orcad/updates/orcad-remote-updater-eligibility.ts) 原本只判断运行平台、启动方式及安装布局。现在先检查构建标志和运行时策略，自托管直接声明仅手动升级，不加载更新实现。不能只隐藏界面按钮或只改发布地址；[主机包](../host.md) 需要独立验签。

**下次验证。** 对照 [seams.md](../seams.md)，用[同一安装夹具](../../../src/main/orcad/updates/orcad-remote-updater-eligibility.test.ts) 做正反检查：自托管拒绝检查、下载、安装，非自托管仍可注册。再用[编译宿主检查](../../../tests/e2e/remote/relay/headless-control.ts) 验证实际 RPC；它没有 supervisor，不能替代前一项。

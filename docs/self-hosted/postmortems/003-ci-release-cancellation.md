# 003 · CI 与 Release 取消排查

**根因未确认。** 工作流定义能说明哪些运行可能互相取消，不能证明某次运行由谁、因何取消。先按工作流和触发事件区分：

- [Mygorca CI](../../../.github/workflows/mygorca-ci.yml)（`15407949c20`）：按 PR 编号或 ref 分组，`cancel-in-progress: true`。同组新运行可能取消正在执行的旧运行。仅改 Markdown 的 push 或 PR 被路径过滤，不等于运行被取消。
- [Mygorca Release](../../../.github/workflows/mygorca-release.yml)（`c46bd1f0723`）：由 `v*` 标签或手动触发，按 ref 单独分组，`cancel-in-progress: false`。不能套用 CI 的解释。`253ac4523e0` 增加了可选的自托管 macOS 备用 runner 和缓存，不证明原 runner 故障或取消问题已解决。
- [Mygorca verification](../../../.github/workflows/mygorca-verify.yml) 使用独立并发组，仅在 PR 事件下启用进行中取消。不要把它的验收作业当成 Release 发布。

在 `v0.1.1`，CI 的 `mygo-desktop` 作业超时上限是 15 分钟，Release 的 `macos` 作业是 90 分钟。仅凭“约 15 分钟”无法断定是超时，更不能把两个作业归为同一故障。

```sh
git show v0.1.1:.github/workflows/mygorca-ci.yml | grep -A3 '^  mygo-desktop:'
git show v0.1.1:.github/workflows/mygorca-release.yml | grep -A3 '^  macos:'
rg -n 'group:|cancel-in-progress:' .github/workflows/mygorca-*.yml
```

**下次取证。** 记录工作流、run ID、attempt、SHA、事件和 ref，核对该版本的并发组、同组时间线、作业结论与日志。区分排队、执行中取消和依赖跳过；缺少直接证据就保留未知。按 [seams.md](../seams.md) 核对同次验收产物，另查发布状态，不从取消结论推断已发布或未发布。

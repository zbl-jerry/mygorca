# 002 · 合并后的 mobile 导入与 controller

**合并结果。** 对比 `4e2ea751a5e` 与第一父提交，三个文件移入更深的目录，仍从 `../distribution` 导入 `selfHosted`。另有 [MobileSessionSheets](../../../mobile/src/session/MobileSessionSheets.tsx) 读取 `controller.createTabClaudeProfiles`，但 `MobileSessionSheetsController` 的 `Pick` 没有列出该字段。

**修正。** `5dd6790c4ce` 把 `bots/create/MobileNewBotSheet.tsx`、`bots/settings/MobileBotSettingsTab.tsx` 和 `dictation/recording/use-mobile-dictation.ts` 的导入改为 `../../distribution`，指回 [mobile/src/distribution](../../../mobile/src/distribution.ts)，并补齐 `Pick`。这是两类独立遗漏，不能只查文件移动。

```sh
git show 5dd6790c4ce -- mobile/src
```

**下次验证。** 先对照 [seams.md](../seams.md) 的 mobile 条目，逐一核对移动后的相对路径和组件实际读取的字段。选用 [mobile 的 `typecheck` 脚本](../../../mobile/package.json) 检查类型，用[根目录的 `build:mobile-web`](../../../package.json) 检查 Web 打包。根目录[默认类型检查项目](../../../config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs) 不含 mobile，[CI 的 mobile 作业](../../../.github/workflows/mygorca-ci.yml) 只运行选定单测，不能替代这两项检查。[Mygorca verification](../../../.github/workflows/mygorca-verify.yml) 的 Linux 宿主作业在安装两个工作区后显式检查 mobile 类型，再构建 Web 包。

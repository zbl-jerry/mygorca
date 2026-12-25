# GAP-11 · orcad 纯业务更新实测（2026-12-25）

建议本轮保留单二进制。这个版本对中，拆分 Bun 节省 637,472 字节（70.4%），拆分 Node 节省 562,070 字节（62.1%）。单二进制的增量本身已小于 1 MB。本轮服务就绪复测中，Bun AOT 单文件的中位数最短。若继续验证，优先评估拆分 Bun，并在切换前完成 `orcad-internal-child` 参数适配、全量子进程回归、签名和公证。

| 布局            | 新版可执行文件 B | 新版独立 JS B | MyGo 新版归档 B | MyGo .delta B | 新进程中位数 ms（范围） |
| --------------- | ---------------: | ------------: | --------------: | ------------: | ----------------------: |
| Bun `--compile` |      199,369,170 |          内嵌 |      82,832,665 |       905,035 | 413.82（409.15–427.98） |
| A · Node + JS   |      122,586,000 |    27,010,266 |      49,122,749 |       342,965 | 423.00（417.34–477.60） |
| B · Bun + JS    |      138,704,976 |    29,925,957 |      79,842,842 |       267,563 | 405.85（398.75–471.74） |

## 测量边界

- `417b876b8c42fb41051cf5f78e2acbd3cb79de31` → `f6220874f92a7d104e746fb59abed177bd122d75`。唯一改动为 `src/main/orcad/runtime-relay/desktop-credentials.ts` 新增两行，向共享连接声明客户端能力。用同一临时源码目录、已安装依赖和历史构建配置，仅替换该文件。两份独立 JS 各增加 29 B。逐目录比较确认单文件版仅 `orcad` 内容变化，拆分版仅 `index.js` 变化。
- 只测 `Contents/Resources/orcad` 入口及其运行时。两条 Bun 路径均使用 `orcad-bun-entry.ts`，含 CLI 和子进程分派，另带 1,293,856 B 的固定 SQLite 动态库。Node 用 `buildOrcadEntry` 构建服务入口，未另打 CLI 和子进程。归档大小受入口覆盖范围影响，不能直接推算整包。未包含桌面宿主、前端、其余辅助文件或发布签名。Bun 1.5.0 对自托管代码 banner 与 `--aot` 同用报 TS100050，因此基线使用非 AOT 编译。
- `delta-roundtrip.go` 离线调用 MyGo `WriteDelta`，以 1.0.0 → 1.0.1 作为测试版本标签，记录内存中的完整增量流长度。三组均通过 `ApplyDelta` 和完整归档解压后的 `diff -qr`，并拒绝截断增量和错误目标版本。签名仅使用临时生成的测试密钥。
- 启动数据来自同一版本对单独重建的复测，各文件大小与增量轮一致。每组先预热一次，再轮换顺序各测 15 次，从创建新版进程到 `--version` 输出 `0.1.0` 并正常退出。每次进程全新，系统文件缓存保留。未部署完整辅助程序，因此未测服务就绪、桌面冷启动或子进程。各组范围重叠，不能据此认定某方案启动更快。

## 服务就绪复测

本轮使用 `e421caa07d` 加本次工作区修改构建的服务，版本和历史增量测试分开记录。表中 SHA-256 前缀对应各组的 `orcad`、`orcad-server.js` 和 `index.js`。同一台 Apple M4 上运行，每种布局先预热一次，再轮换顺序各启动 15 个全新进程。

| 布局              | 入口 SHA-256 前缀  | 就绪中位数 ms |           范围 ms |
| ----------------- | ------------------ | ------------: | ----------------: |
| Bun AOT 单文件    | `162538ca98665d54` |        362.18 |     354.86–367.35 |
| Node + JS         | `34960da722dc12ae` |      1,355.67 | 1,335.28–1,428.12 |
| Bun + JS 开发原型 | `9cca612ed4af95f4` |        735.01 |     716.62–758.66 |

- 每次使用独立空目录作为 `HOME` 和 `ORCA_USER_DATA`，设置 `ORCA_BACKGROUND_LAUNCH=1`、`ORCA_SELF_HOSTED=1` 和 `UV_THREADPOOL_SIZE=16`。统一参数为 `--bind 127.0.0.1 --port 0 --no-pairing --json`。计时从发起进程创建到读到 `orca_server_ready` 的 JSON 行，要求端口有效且 `health.terminalDaemon.selfTest.ok` 为真。系统文件缓存保留，后台同时有 Gradle 下载。
- 单文件使用 `build-orcad-bun.mjs` 原生 AOT 产物。Node 使用 `build-orcad.mjs` 及 `.runtime-node` 对应的 24.22.3 可执行文件。拆分 Bun 用相同的 `orcad-bun-entry.ts` 和生产定义，以 `--target=bun --minify` 关闭 AOT 构建。随附同版服务辅助文件和 SQLite，按未打包开发目录运行 `bun index.js`。直接沿用单文件的发行目录标记会触发运行时引用检查，拆分方案仍须定义专用的校验和启动方式。
- 全部 45 次正式样本通过就绪检查。这个测试只覆盖无头服务启动，未测桌面交互、首次终端回显或发行签名。

## 复现历史增量与入口探针

macOS 15.7.7 arm64，Node 24.22.3、缓存 Bun 1.5.0、Go 1.27.3。本次测量使用 MyGo v1.0.0-beta.14；脚本运行时读取 `mygo-desktop/go.mod`，使用其他版本时结果可能不同。需本地 Git 历史、已安装依赖、Go 缓存和已有 `out/mygorca-libs/darwin-arm64/orcad.libsqlite3.dylib`。脚本只读取该库，在临时目录构建并自动清理，输出采样、字节数及 SHA-256。

```sh
ORCA_BACKGROUND_LAUNCH=1 bash config/scripts/mygorca/measure-delta.sh
```

本轮增量 SHA-256 按表格顺序排列。

```text
1d05a07bf66745144e8672a1aae95094d52b5ee63ca713afce9fb1dbf1414149
70b44f2d902253ac381441f83575ec88a00057c77bd39729f7a51eb94b7a212b
7a0a378cd045768dbbe4383cfc581f084ffa87d7787f60889e40aeabef14b68a
```

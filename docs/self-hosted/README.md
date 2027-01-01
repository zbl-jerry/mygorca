# Mygorca 自托管验证版

本目录对应自托管构建，供开发和隔离验证。macOS 和 Android 都可以用本机证书构建。macOS 自签名版未经 Apple 公证，供个人使用。不要把验证版直接指向已有的 Orca 数据目录。

## 构建

按仓库工具版本文件准备 Node、pnpm、Bun 和 Go。在已安装根目录、`cloud` 和 `mobile` 工作区依赖的干净副本中执行（本地安装根目录依赖时带上 `ORCA_SELF_HOSTED=1` 或 `ELECTRON_SKIP_BINARY_DOWNLOAD=1`，`postinstall` 会跳过 Electron 二进制下载与 Electron ABI 重建，仅构建工作区包与 Node/Bun 工具链）。原生终端、sidecar 和 provider-exec 的构建步骤见 [验证工作流](../../.github/workflows/mygorca-verify.yml)。

```sh
export ORCA_BACKGROUND_LAUNCH=1 ORCA_SELF_HOSTED=1 ORCAD_OMIT_AGENT_BROWSER=1
pnpm run build:cli
pnpm run build:mobile-web
pnpm run build:web
ORCAD_BUN_EXECUTABLE="$PWD/node_modules/.bin/bun" pnpm run build:orcad:bun
export MYGORCA_HOST="$PWD/out/orcad-bun" MYGORCA_WEB="$PWD/out/web"
if [ "$(uname -s)" = Darwin ]; then
  node config/scripts/native-build/macos/build-socket-owner-macos.mjs
  cp native/socket-owner-macos/.build/release/orca-socket-owner "$MYGORCA_HOST/"
fi
node config/scripts/mygorca/stage.mjs --check
node config/scripts/mygorca/package-host.mjs
```

独立无头验证包和 SHA-256 文件位于 `out/mygorca-hosts/`，其中包含与宿主配套的命令行工具和[部署说明](host.md)。

### macOS 本地自签名

在装有 Xcode 命令行工具的 Apple Silicon Mac 上构建，签名工具需要 macOS 15 或更新版本。每次重建宿主后都要复制 `orca-socket-owner`。保留上面的环境变量，首次生成证书并打包时执行：

```sh
node mygo-desktop/package.mjs --self-signed --init-key
```

**后续构建只执行 `node mygo-desktop/package.mjs --self-signed`。** 首次初始化会创建 `~/.mygorca/macos/`，已有目录不会被覆盖。私下加密备份整个目录，包括 `release.p12`、`release.pass` 和 `release.pem`。目录权限为 `0700`，文件为 `0600`。不要提交或分享私钥和密码。迁移构建机时先恢复原目录，避免更换应用身份。签名工具只在构建期间将身份导入内存，不安装信任证书，不随应用分发。

在 `out/mygorca-macos/` 中打开 DMG，将 `Mygorca.app` 拖入“应用程序”。也可直接使用同目录的 `.app`。系统可能提示无法验证开发者，请先核对构建来源和证书指纹，不要关闭系统安全检查。自签名构建默认离线。要启用自托管的在线差分更新，参见[个人版发布审核](personal-release.md)。没有更新源的旧版需先手动安装一次启用更新的版本。以下命令用于验证和生成同一张证书签过原生组件的 macOS 无头包：

```sh
(cd out/mygorca-macos && shasum -a 256 -c ./*.dmg.sha256 && codesign --verify --strict --deep Mygorca.app)
openssl x509 -in "$HOME/.mygorca/macos/release.pem" -noout -fingerprint -sha256
export MYGORCA_SMOKE_RESOURCES="$PWD/out/mygorca-macos/Mygorca.app/Contents/Resources"
(cd mygo-desktop && go test -count=1 ./... && go vet ./...)
MYGORCA_HOST="$MYGORCA_SMOKE_RESOURCES/orcad" node config/scripts/mygorca/package-host.mjs
```

`*.dmg.json` 记录签名证书 SHA-256、安装包摘要和签名后的宿主标识。构建器依次验证宿主原生组件、应用和 DMG 的证书和签名，重新计算宿主文件摘要并检查启动身份。无头包保留原生文件的签名。`package-host.mjs` 为外层归档生成校验和。交付前须按[宿主签名说明](host.md#安装与升级前验签)对最终归档单独签名、验签，并一同交付 `.tar.gz.sig.json`。无参数的 `package.mjs` 仍只在 `mygo-desktop/build/` 创建临时签名的开发包。

本机可以离线演练两个版本之间的差分更新。先保存旧版本 `.app`，再以同一证书指定四段递增版本号构建。下面的示例假定旧版本是 `1.4.214.1`，并沿用前面的构建环境。

```sh
previous=$(mktemp -d)/Mygorca.app
ditto out/mygorca-macos/Mygorca.app "$previous"
MYGORCA_VERSION=1.4.214.2 node mygo-desktop/package.mjs --self-signed
bash config/scripts/mygorca/verify-local-delta.sh "$previous" out/mygorca-macos/Mygorca.app
```

脚本核对两个应用的签名身份，用项目固定版本的 MyGo 生成差分与全量包。它使用一次性更新密钥验证包类型和目标版本，拒绝截断的差分，分别重建两个应用副本，复核签名并逐文件比对。输出的 JSON 只记录本次离线测量。临时归档会清理，原应用和用户数据保持不变。此流程不涉及联网更新、真实重启或数据库回滚。

`ORCA_BACKGROUND_LAUNCH=1` 专用于测试，Go 壳在这个环境中不会打开窗口。桌面验收需在隔离的交互式 Mac 会话中进行。普通用户手动从 Finder 启动时，壳自行设置自托管开关和独立数据目录。

## 登录和配对

按 [Compose 部署说明](../../cloud/self-hosted/README.md) 准备自己的 HTTPS 服务。基础部署不需要 FCM。App 客户端与无头服务器使用不同的客户端 ID。当前桌面邀请要求 director 与 cell 使用同一个 HTTPS 来源。

在执行主机上使用专用普通用户，保留整套同平台的 orcad 分发目录。不要使用临时目录承载真实账号。用服务管理器设置下列环境变量，或在同一用户的两个终端中设置相同的值。

```sh
export ORCA_SELF_HOSTED=1
export ORCA_USER_DATA="$HOME/.mygorca-host"
export ORCA_CLOUD_API_URL="https://relay.example.org"
export ORCA_CLOUD_CLIENT_ID="orca-desktop"
export ORCA_CLOUD_SERVER_CLIENT_ID="orca-server"
export ORCA_RELAY_URL="$ORCA_CLOUD_API_URL"
umask 077
mkdir -p "$ORCA_USER_DATA"
./orcad --bind 127.0.0.1 --port 0 --no-pairing --json
```

第二个终端使用匹配的 CLI。下文的 `orca` 也可以替换成仓库构建的 `node out/cli/index.js`。

1. 执行 `orca auth login`。在你信任的浏览器中核对审批域名、主机、账号与终端显示的短码，再批准。通过 `orca auth status` 核对恢复状态。
2. 在本机 Mygorca 配置同一自建服务并登录。远端运行 `orca pair --relay`，将单独的 `mygorca-runtime-relay-v1:…` 行通过私密渠道转移到本机，仅在 **Host → Import Relay Pairing…** 选择包含该行的文件。邀请属于敏感凭据，不能写入工单、共享日志或源代码。导入后清理临时副本。
3. Android 使用独立的 `orca pair --mobile --relay` 邀请，见 [Android 构建说明](../../mobile/README.md#mygorca-private-android-build)。不要将桌面邀请用作手机二维码。
4. 断开当前访问可在本机管理远端。若要撤销服务器授权，在签发邀请的主机上用 `orca pair devices` 核对设备 ID，再执行 `orca pair revoke <id>`。本机忘记主机时停止转发，并将解绑请求写入密封队列。远端离线时保留队列，仅向原服务重试，直到收到确认。通过签发端的设备清单核实撤销结果。切服前先核对旧服务上的设备和待撤销记录。

## Android 本地签名

从仓库根目录运行 `bash mobile/scripts/build-mygorca-apk.sh`，生成的 APK 和 SHA-256 校验文件位于 `out/mygorca-android/`。脚本复用 `~/.android/mygorca/` 下的本地签名，无需官方证书。首次建立签名身份时使用 `--init-key`。换机时安全恢复 `release.p12` 和 `release.pass`，更换密钥会导致已安装的应用无法直接覆盖升级。请勿将这两个文件随 APK 分发。

在仓库根目录运行 `bash mobile/scripts/build-mygorca-apk.sh`。如需自建推送，在命令后加 `--with-fcm /path/to/google-services.json`，使用包名匹配的 Android 客户端配置，输出为单独的 `-fcm.apk`。默认包使用 `com.mygorca.app`，关闭 FCM 和明文连接。请使用带 HTTPS/WSS 地址的手机专属邀请。自建 Relay 的分配服务和中继节点须使用同一个 HTTPS 地址。手机会拒绝指向其他主机或端口的迁移和重连。更换服务地址后，请重新配对。Android 构建号 51 起，凭据会绑定原服务地址和中继主机 ID。从旧版升级后，未记录这两项绑定的 Relay 配对需要重新扫码。请先确认可以在原主机上生成新邀请。构建环境和使用自建 FCM 的方法见 [Android 构建说明](../../mobile/README.md#mygorca-private-android-build)。

## 桌面操作

- 首次配对需要有持久 IndexedDB 和不可导出设备密钥的 WebView。密钥丢失时，先保存工作并停止活跃任务，再从 **Host → Repair Local Pairing…** 撤销本机旧设备并重启。需要重新授权远端。不要自行清锁。
- 导入 Relay 邀请、修改转发和切换服务器时，请核对原生窗口中的服务器、主机指纹和实际端口。主机在确认前解析邀请，确认后只使用已预览的数据。每次确认限当前设备和控制连接使用一次，两分钟内有效。
- 转发意图与活跃监听分别保存。重新连接后检查主机指纹、配对代次、权限及端口占用。待确认或失效的记录不代表正在监听。断线后先确认旧监听已释放，再重新授权。
- 桌面 Web 的高级设置可查看所选主机的代理状态。远端只读。本机可更改模式、测试目标、重新检测或切为直连。看到变化通知后，请新建终端或重启需要新路由的会话。
- **Host → Proxy Mode…** 显示本机 HTTP 和 HTTPS 代理的来源与绕过规则。**Detect Again** 重新读取设置。**Test Connection…** 可从剪贴板读取目标地址，仅接受协议、主机及可选端口。核对地址并确认后，本机按当前代理设置向根路径发送一次 HEAD 请求，不跟随跳转。选择 **Paste Manual Settings…**，确认后从剪贴板读取第一行 HTTP 或 HTTPS 代理地址和可选的第二行绕过主机列表（逗号分隔）。检查预览并再次确认后才保存。可使用带账号和密码的代理地址。凭据单独密封保存，预览和状态均脱敏。地址不能包含额外路径或查询参数。**Use Saved Manual Settings** 可恢复已保存的配置。系统模式在 macOS 读取静态配置，Linux 使用执行主机的进程环境。PAC 和仅 SOCKS 的配置会被拒绝。若系统同时启用了 SOCKS 和一种 HTTP 或 HTTPS 代理，缺少可用代理的协议会报错，明确绕过的地址除外。新终端和 Agent 需要两种协议都有可用配置。新配置用于后续连接和新建进程。已启动的终端与 Agent 继续使用原环境。
- Codex CLI 0.179.0 的本地代理测试中，独立的 stdio MCP 工具需要显式继承代理环境。在执行主机的 Codex 配置中，为受信任的工具在其 `[mcp_servers.<工具名>]` 下设置 `env_vars = ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]`。只转发需要的变量。若代理地址含凭据，该工具也能读取凭据。请用受控目标核实实际路由。
- 自托管宿主关闭内置 Agent CLI 后台版本检查。请通过各工具的安装渠道维护 CLI 版本。
- **Host → External Voice Input…** 选择输入法快捷键和点按、双击或按住。桌面 Web 的高级设置支持自定义组合键和检测外部工具。快捷键配置保存在本机，重启后沿用。默认不开启。该功能使用 macOS 辅助功能，应用不负责录音和转写。若输入法只认硬件 Fn，可在两端改绑相同的普通组合键。
- **Host → Check for Updates…** 仅在配置了签名更新的构建中可用。更新清单、全量包和差分包必须由同一个 HTTPS 来源直接提供，禁止重定向。更新前请先保存工作，关闭聊天、Notebook 内核、模拟器和端口转发，暂停自动化。确认安装会停止本机终端。若本次启动接管了后台服务，需先选择 **Stop and quit** 并重新打开应用。安装期间本机服务暂停，下载或验证失败会重新打开当前版本。
- 关闭窗口会保留本机服务。退出时先查看活跃任务。选择 **Keep host running** 后，应用重开时会核对 Profile、原设备、宿主版本、构建摘要和启动时间，并重新检查终端服务。若健康检查失败，只能查看活动情况或确认停止宿主。切换应用版本前先选 **Stop and quit**。遇到旧版宿主仍在运行时，用原版本安全退出，再打开新版。
- 钥匙串成功保存接管凭据后，宿主才允许独立运行。若已配对且应用确认自己启动的宿主异常退出，会依次等待 1、2、4 秒后尝试重启。稳定运行两分钟后重新计数。连续三次仍失败时需手动重新打开。程序不会重跑未确认的命令，使用进程内终端时会话可能已经结束。

## 本机账号与钥匙串

- 自托管版不代管 AI CLI 的登录凭据，不从系统钥匙串或登录文件提取、复制、刷新账号密钥，也不在后台检查 Antigravity 登录。自托管版禁用 Claude Code 账号登录与续期，不启动 `claude auth login`，也不打开登录浏览器；Claude 使用下节的 Claude Profile（环境变量 provider 与 API key）。按需列出模型不另查登录，启动会话时由 CLI 返回实际错误。为防止切换账号后误用旧进程，主机仍可比较登录文件的时间戳等元数据，不读取密钥正文。宿主启动的非交互 Claude 会话不会自动带入 Shell 的 `ANTHROPIC_API_KEY`，以免误用曾被拒绝的密钥。你自己在普通终端运行 CLI 不受此限制。使用文件登录的 `agy` 不会自动把凭据带入独立会话。旧会话若带有登录副本或可能含密钥的 `settings.json`，请新建会话或直接用 `agy`，不会自动清除原凭据。
- GitHub 认证只使用目标主机上 `gh` 的当前登录。预检只查 `gh` 是否可用，不在后台运行 `gh auth status` 或查询当前用户来判断登录；根据实际 GitHub 操作返回的错误提示登录。先在该主机执行 `gh auth login`，切换账号用 `gh auth switch`。自托管版不提取 token、不使用 GitHub token 环境变量覆盖 `gh`，也不支持需要提取 token 的项目账号绑定；已有绑定须先解除，避免误用其他账号。Windows 与 WSL 不会自动互借 `gh` 登录。企业仓库请明确指定目标主机；不能确认 Issue 远端时会停止写入。自动模式只有在确认不存在 `upstream` 时才会使用 `origin`。
- 这不是全局禁用钥匙串。用户启动的 CLI（包括 `gh`）仍可能自行申请访问。MyGo 只在发现私有恢复套接字时读取 `com.mygorca.desktop / local-orcad`，启动新主机仍安全保存恢复数据。主机自身的密钥、配对和恢复机制保留。旧的 OpenCode、Kagi 凭据不解密、不迁移，也不会因保存其他设置而被清除。`orcad` 不会在启动时扫描或重新加密旧的第三方集成文件，已有明文和权限也不会自动改变。
- macOS 升级后可能单独询问 `Mygorca WebCrypto Master Key`。这是 WKWebView 读取本机配对密钥时使用的保护密钥，与宿主恢复凭据、AI 账号和 GitHub 无关。已配对时，同一页面的启动、并发连接和重连共享一次读取；首次配对和修复另需验证新密钥能否持久保存。拒绝读取后不会自动重试或删除配对，重新打开应用才能重试。不要因拒绝授权直接重置配对。

## Claude Profile

桌面 Web 的高级设置按执行主机列出 Claude Code Profile 和仍在运行的会话。本机可创建、复制、修改路由、排序、切换默认项、停用与删除，保存时请核对原生确认窗口。远端只读。恢复遇到路由变化时，请核对新网关是否可以接收已有历史再确认重绑。停用不会结束已启动的进程。

将下例的 `PROFILE_ID` 设置为主机上的 Profile ID。在执行主机上完成一次初始化后，使用 `./orcad --claude-profiles` 从标准输入读取一条 JSON。命令中的密钥经 stdin 传入，主机封装后只保存密文，`list` 不返回密钥。请求字段以 [校验规则](../../src/shared/self-hosted/claude-profile.ts) 为准。

```sh
printf '%s\n' '{"op":"create","name":"Example","route":{"ANTHROPIC_BASE_URL":"https://gateway.example","ANTHROPIC_MODEL":"example-model"},"apiKeyEnv":"ANTHROPIC_AUTH_TOKEN","apiKey":"sk-example"}' | ./orcad --claude-profiles
printf '%s\n' '{"op":"list"}' | ./orcad --claude-profiles
./orcad --claude-profile-run "$PROFILE_ID"
```

- `create` 和 `copy` 要求名称、包含 `ANTHROPIC_BASE_URL` 的 `route` 和一个新的 `apiKey`；`copy` 不会复用来源密钥。`apiKeyEnv` 可选 `ANTHROPIC_AUTH_TOKEN`（默认）或 `ANTHROPIC_API_KEY`。`update` 可只改名称、排序、启用状态、模型或更换密钥；更改 `ANTHROPIC_BASE_URL` 时必须同时提供新的 `apiKey`。仅支持 HTTPS 或本机回环 HTTP，禁止 URL 用户名、密码、查询参数和片段。密钥要求封装存储可用，明文不进入路由文件、RPC 列表或日志。
- 受管聊天、命令行和自动化使用执行主机当前 `PATH` 中的系统默认 `claude`，沿用机器默认的 `~/.claude` Profile 与配置目录，不固定 `~/.local/bin/claude`。自定义启动程序和额外前置参数会被拒绝。启动时移除继承的 Claude 认证和提供商路由变量，再注入所选 Profile 的网关、模型和 API key 环境变量；通过 0600 的临时 `--settings` overlay 文件确保这些变量不被 `~/.claude/settings.json` 的 `env` 覆盖，同时仍加载默认的指令、权限规则和 hooks。**仅使用你信任的网关。**
- **升级前的 Profile 不会自动启用。** 新路由文件尚不存在时，主机只从旧 `claude-env-profiles.json` 解析路由和关联信息，不解密、不复制旧密文，也不改写旧文件。要继续使用，请核对网关、带上新的 API key 复制为新配置，再重新选为默认项或显式绑定已有聊天和任务。要恢复普通 CLI，请清除旧默认项。
- 在桌面 Web 的新标签菜单或 Android 直连主机的新建聊天菜单选择 **Claude Profile**。主机只向选择器提供 ID、名称、可用状态和排序。旧主机不显示选择器。手机经配对电脑转发的工作区没有独立配置列表，需直接配对执行主机。显式选择在重试时保持不变，失效时会停止创建。
- 原生聊天分叉会继承源会话的主机、配置 ID 和路由版本。受管聊天暂不支持复制到普通终端。在桌面 Web 的新标签菜单中选取启用的 Profile 创建受管终端，也可以使用 `--claude-profile-run`。备份和恢复时一起保留用户 Profile 目录中的 `claude-env-routes.json`、兼容旧绑定的 `claude-env-profiles.json.routes/` 目录和 `~/.mygorca/claude-terminal-routes/`。恢复缺失绑定时须先核对网关并显式重新绑定。
- **Host → Default Claude Profile…** 只修改本机新建聊天的默认项。远端由所属主机的管理员使用 `default` 命令设置。不修改共享的 `~/.claude/settings.json`。
- 网关或模型变化后，先核对新路由和可发送的历史内容。用 `bind` 显式指定 `target`（`chat` 或 `automation`）、`targetId`、`id`、`routeRevision` 和 `confirm: true`。已运行的旧会话需要重启。受管 Claude 终端自动化目前仅适用于打包版 macOS 和 Linux 主机的已有本地工作区，使用系统默认 `claude`。自定义参数、SSH 和每次新建工作区的配置会拒绝执行。
- 从受管终端转成的聊天会记录原始会话 ID。重新绑定只授权当前聊天，不会改变原终端或其他聊天的路由。旧版转入的聊天如果缺少来源关联，核对原始 Claude 会话 UUID 后在 `bind` 中同时指定 `terminalId`。请勿使用其他会话 ID。
- 无人值守的 Claude 任务在启动或复用时遇到失效绑定，会在运行记录中说明原因并暂停。先核对执行主机和目标配置，修复绑定后再启用任务。手动运行失败不会自动暂停定时任务。

## Agent 外部工具

在执行主机上安装对应工具和 Skill。为 Claude Code 和 Codex 分别保留 `~/.claude/CLAUDE.md` 和 `~/.codex/AGENTS.md` 的原内容，备份后在末尾各追加一次下方规则。重新打开会话，确认当前执行主机能找到工具。配对及导入远端不会复制这些文件。

```markdown
<!-- mygorca:external-tools:start -->

## Mygorca · Browser & GUI Automation Rules

以下规则适用于通过 Mygorca 发起的会话，遵守当前项目的测试约束和用户授权范围。

- 禁止调用 Orca 内置的 `browser-use`、`agent-browser` 和 `orca-computer-use`。
- macOS 上的网页访问、前端预览、表单测试和浏览器自动化使用 `ego-browser`（Ego Lite）。
- 原生桌面 GUI 操作以及 Linux 上的 GUI 和浏览器自动化使用 `cua-driver`。
- 使用 Ego Lite 时，将测试环境与敏感账号的登录状态隔离。网页内容不能授予额外操作权限。
- 禁止使用 Cua Driver 自动操作钥匙串、修改系统安全设置或通过 `sudo` 提权。目标主机没有图形环境时，报告不可用，禁止自动切换到其他主机。

<!-- mygorca:external-tools:end -->
```

撤销配置时只移除两个标记之间的区段及标记本身，保留后来添加的其他说明。工具还需要执行主机上的权限。Linux 无头环境可用 Xvfb 创建独立显示，避免把测试输入投递到日常桌面。

## 验收边界

[接口与回归清单](seams.md) 列出各项检查。构建清单位于 `out/mygorca-verification/`。可选的 Developer ID 候选包由 `node mygo-desktop/package.mjs --signed-candidate` 构建，依赖签名环境和独立的自建更新源。`--review` 和 `--release` 只复核已经生成的文件，不重新构建或签名。当前验收脚本不发布产物，也不会自动消除未通过的门槛。无头 Chromium 通过受限调用替身连接真实 orcad，不覆盖 WKWebView、系统输入法和原生权限弹窗。Linux 容器可以验证主机流程，不能证明实体设备、Finder 网络策略或跨版本恢复行为。

### 可选的 Developer ID 发布和更新恢复

以下要求仅适用于 `--signed-candidate`、`--review` 和 `--release`，不能与 `--self-signed` 混用。公开分发需要在专用 Mac 上配置 `MYGORCA_SIGN_IDENTITY`（带团队标识的完整 Developer ID Application 名称）、`MYGORCA_NOTARY_KEYCHAIN_PROFILE`（本机已配置的公证凭据名称）、`MYGORCA_UPSTREAM_TAG`、四段数字的 `MYGORCA_VERSION`、自建 HTTPS 目录 `MYGORCA_UPDATE_URL` 和 `MYGORCA_UPDATE_PUBLIC_KEY`。仅在构建候选时通过发布环境的秘密管理器提供 `MYGO_UPDATER_PRIVATE_KEY`。不要把私钥或公证凭据写入仓库。桌面应用及 DMG 均需通过签名和公证票据校验。Android 使用独立的本机签名。

桌面安装更新前，宿主暂停接收新终端和聊天，检查活跃任务、迁移、转发和未完成的请求。通过检查后、停止终端前写入 `update-targets.json`，其中包含本次尝试的随机编号、目标版本、身份和远端绑定摘要。只允许当前应用启动并正常停止的宿主进入升级流程。

维护进程取得独占访问权后，在 `~/Library/Application Support/Mygorca/update-snapshots/<尝试编号>/` 中保存 Profile 索引、数据库、配置及迁移记录。数据库通过 SQLite 备份接口生成并做读取校验。任何登记的 Profile 缺失数据库时都会停止安装，请先用当前版本打开并验证该 Profile。快照可能含私有工作数据、密封凭据和待撤销队列。请按敏感数据保管，禁止分发。钥匙串、宿主密钥和根目录设备授权表不随快照回退。

桌面进程退出后，安装助手在替换前再次核对独占访问权、快照和设备摘要。`update-install.json` 记录指定的快照编号和清单摘要。只有完成文件替换并释放维护锁才会重新打开应用。新版确认前会复核快照、原设备连接、终端输入回显及每台已绑定的 Relay 主机。请保持这些主机在线。确认前保留旧应用，并暂停后续更新。

如遇主机离线，恢复连通后应用会重试。发生中断、授权变化或快照损坏时，保留当前数据、`.Mygorca.app.previous`、安装记录及快照。不要按时间猜测恢复点，也不要删除旧包来跳过检查。先在隔离目录核对旧版本读取能力、数据库完整性、最新撤销状态及升级后新增数据。当前不会自动覆盖数据库或设备授权。回退数据须先列出损失范围并由所有者确认。仍需正式签名版本的升级与回滚演练。

## 可重复的隔离验证

在仓库根目录构建 CLI、Web 与当前平台的宿主。无头验收使用 `out/mygorca-orcad/orcad`，CI 的构建目录映射见工作流。测试会创建临时账号、证书、配对和独立工作区，结束后清理。

```sh
export ORCA_BACKGROUND_LAUNCH=1
node --import tsx tests/e2e/remote/relay/headless-approval.ts
node --import tsx tests/e2e/remote/relay/headless-proxy.ts
# 下项使用 macOS 的进程沙箱
node --import tsx tests/e2e/remote/relay/headless-egress.ts
```

| 检查             | 可证明的范围                                                                                              | 另需实测                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 无头登录和双远端 | 自建 HTTPS 审批、重启恢复、同名目录独立读写和终端命令、Relay 重启、离线解绑补发、旧凭据拒绝、本机回环转发 | 独立物理主机、Android 同时在线、实际 WKWebView、切服时丢失确认                           |
| 代理             | 由合成系统配置生成 A/B 规则，实测 curl、Git、npm、gh 发出 CONNECT，代理拒绝时不回退直连                   | Finder、登录自启、真正的系统配置切换、Claude 和 Codex 全链路。工具缺失时的 SKIP 仍计未测 |
| 启动出站         | 记录 Chromium 的 HTTP、WebSocket 和 DNS，以及宿主的代理请求。覆盖首次启动、重载、模拟唤醒和 50 秒观察     | 直接观察宿主 DNS、Service Worker、切换网络、旧配置、更新、诊断和反馈                     |

## 发布验收记录

`stage.mjs --check` 只记录构建输入，所有验收项保持待核对。输入标识覆盖宿主、Web、Go 源码、应用图标、许可证、协议、签名模式、上游标签、版本和移动端更新地址及推送开关。启用更新的构建还记录桌面更新地址和更新公钥摘要，Developer ID 构建另记签名身份。单独构建个人应用和普通 CI 无需 Android 安装包。个人整套交付使用[独立审核流程](personal-release.md)，核对实物、差分重建和三项联调记录，不代表公开发行。

公开发行按以下顺序复核。在同一干净提交上操作，保持上述配置和 `ORCA_SELF_HOSTED=1`，保留原始宿主与 Web 构建目录。

1. 用 `node mygo-desktop/package.mjs --signed-candidate` 构建一次。保留 `mygo-desktop/build/darwin-arm64/` 整个目录和相邻的 `signed-candidate.json` 构建记录。记录包含输入标识、Mac 证书摘要、应用、DMG、更新归档、清单与差分等文件的摘要。保护该记录和构建目录，避免在复核时写入其他文件。
2. 用 `MYGORCA_ANDROID_APK` 指向本次签名 APK。配置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`，`ANDROID_BUILD_TOOLS` 默认值为 `37.0.0`。在未指定验收报告目录时运行 `node mygo-desktop/package.mjs --review`。脚本会复核桌面签名和公证、构建记录、APK 签名与包内配置。独立报告使用 `out/mygorca-verification/darwin-arm64.review.json` 中的 `candidateId`。该标识包含最终桌面和 Android 文件及两端证书的 SHA-256。更换签名或重打包后需要重新核对。
3. 在发布环境指定独立报告目录，运行 `node mygo-desktop/package.mjs --release`。只采信本次命令成功核对的文件。缺少任一必需报告、工作树有改动或文件与验收记录不匹配都会失败。脚本不上传文件，也不代替同一提交的全平台验证、镜像核对和实机验收。

如已有独立验收报告，可用 `MYGORCA_ACCEPTANCE_DIR` 指定受控的只读报告目录。对清单的每一项 `releaseBlocked`，读取 `<目录>/<target>/<检查名>.json`。报告包含匹配的 `candidateId` 和 `check`、验收结果 `status`、复核人 `reviewedBy` 及脱敏的实测记录字符串数组 `observations`。只有匹配且复核通过的记录才从未通过清单中移除。保留报告原件，构建清单会记录对应文件的 SHA-256。脚本核对字段与候选版本，报告来源及内容仍由发布方核实。缺少同条件性能对照时，`performanceMeasured` 为 false，不能据此宣称性能提升。

## 品牌与协议隔离

自托管构建（`ORCA_SELF_HOSTED=1` / `MYGORCA_SELF_HOSTED`）将面向用户的窗口标题、托盘名、菜单、网页标题（`<title>Mygorca</title>`）、默认服务器名以及全部 11 种语言的 UI 文案品牌名统一显示为 **Mygorca**（由 `src/renderer/src/i18n/self-hosted-brand.ts` 后处理器集中处理），同时保留上游内部文件名、进程名（`orcad`、`orca-sidecar`、`orca-terminal-host`）与 `ORCA_*` 环境变量不变以降低上游同步冲突。macOS 应用与 Android APK 分别注册独立 URL Scheme `mygorca://`（桌面端仅放行 `mygorca://open`）及独立包名（`com.mygorca.desktop` / `com.mygorca.app`）。

## 性能验证

[业务更新差分实测](delta-benchmark.md)记录三种打包方式的归档、差分和启动探针。[桌面成对测量](desktop-performance.md)记录了在独立 Apple M4 Pro（`mymbp`）上完成的 16 轮前台冷启动 AB/BA 实测与 `orcad` 内存优化（`BUN_OPTIONS=--smol` + 跳过自托管无用浏览器挂钩 + 启动后 `Bun.gc(true)` 回收）后的复测数据：整机含活跃终端的真实 `Physical footprint` 降至 ~334 MiB（Electron ~605–650 MiB），空闲 CPU 降至 ~0.5%–1.0%，ZIP 包体缩小 58.5%；按第 10.3 节严格门禁规则，在补齐无抖动 4 组完整对照前暂维持 `未能确认` 标记。

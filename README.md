<h1 align="center">
  <img src="resources/build/icon.png" alt="Mygorca" width="64" valign="middle" /> Mygorca
</h1>

<p align="center">
  <strong>轻量、自主可控、完全去官方云端的自托管 Agent IDE</strong><br/>
  基于开源 <a href="https://github.com/stablyai/orca">Orca</a>，以 MyGo（macOS WKWebView）薄壳替换 Electron，内置自建中继与多套 Claude Code 环境隔离。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="License: MIT" />
  <img src="https://img.shields.io/badge/Desktop-macOS%20arm64%20(MyGo)-4493F8?style=flat" alt="macOS arm64 MyGo" />
  <img src="https://img.shields.io/badge/Headless%20Host-macOS%20arm64%20%7C%20Linux%20x64-4493F8?style=flat" alt="Headless Host" />
  <img src="https://img.shields.io/badge/Mobile-Android%20APK-34A853?style=flat" alt="Android APK" />
</p>

---

## 核心特性

- **MyGo 原生薄壳替换 Electron（macOS arm64）**
  - 使用无 cgo 的 MyGo（WKWebView）承载 Web 前端，本机 `orcad` 同源托管页面与加密 RPC，父子进程通过 `0700`/`0600` 私有 Unix 域套接字完成受控交互、崩溃重启与后台接管。
  - **实测轻量化收益**（Apple M4 Pro，同提交 `56d7cd9adc` + `af86fb6072` 优化）：ZIP 安装包 **-58.5%**（103.2 MiB vs 248.9 MiB），磁盘占用 **-52.6%**，空闲 CPU **~0.5%–1.0%**（vs Electron ~6.8%），整机真实 `Physical footprint`（含活跃终端）降至 **~334 MiB**（vs Electron ~605–650 MiB）。详见 [桌面性能实测](docs/self-hosted/desktop-performance.md) 与 [差分更新实测](docs/self-hosted/delta-benchmark.md)。
- **完全自建中继、认证与可选推送（零官方云端外发）**
  - Docker Compose + Caddy 单机同源 HTTPS 部署 `relay-auth`、`relay`（combined + SQLite）与可选 `push`（FCM HTTP v1）。
  - 支持**无头主机浏览器审批登录**（`orca auth login`）、**桌面经自建 Relay 操控多台无头电脑**（`orca pair --relay` + `mygorca-runtime-relay-v1` + E2EE v2）、**远程端口回环转发**（含持久化意图与断开同步）以及 **Android 扫码直连**。
  - 统一策略层（`src/shared/self-hosted/feature-policy.ts`）彻底禁用遥测（PostHog）、诊断/崩溃上传、提供商托管账号与用量轮询、内置语音模型（STT）、内置浏览器/Computer Use、技能/Bot/Artifact 云端分享与官方 `tool-oauth` 代理，且 Push 未配置时绝不回落官方网关。
- **系统代理全链路自动继承**
  - macOS 从 Finder / 登录自启时自动读取静态系统 HTTP/HTTPS 代理，支持按执行主机切换「跟随系统 / 手动配置（含密封认证）/ 不使用代理」，统一覆盖 PTY、Claude Code、Codex、Git、`gh`、`npm`、HTTP 逐跳重定向与 WebSocket，必经代理失败时拒绝静默直连，并在 Web 高级设置与唤醒通知中提供测试和一键恢复。
- **多套 Claude Code Profile（共享 `~/.claude`）**
  - 所有 Profile 共用 `~/.claude`（Skills / MCP / hooks 复用），凭据经主机 `SecretStore` 密封存储，严禁明文回显。
  - 支持在 Web 设置页按主机管理 Profile、轮换密钥（不升 `routeRevision`）、网关变更弹窗确认重绑、检测 `~/.claude/settings.json` 环境变量冲突，以及原生聊天、受管终端、Android 与自动化任务全链路绑定。
- **外部工具解耦与外部语音热键**
  - 网页自动化交给 [Ego Lite](https://github.com/citrolabs/ego-lite)（`ego-browser`），原生桌面 GUI / Linux 自动化交给 [Cua Driver](https://cua.ai)（`cua-driver`），设置页内置本机/远端状态检测与规则一键复制，不内嵌第三方二进制。
  - 内置语音输入按钮改造为 macOS 外部语音输入法热键触发器（零 cgo `purego` + `CGEvent`），支持自定义快捷键、短按/双击/按住模式与持久化配置。
- **独立品牌隔离与签名差分更新**
  - 独立 `Mygorca.app`、`com.mygorca.desktop`、`~/Library/Application Support/Mygorca`、`mygorca://` URL Scheme 与 Android 包名 `com.mygorca.app`，与官方 Orca 共存不串数据；所有 UI 展示名自动品牌化为 **Mygorca**。
  - 支持本地自签名与 Developer ID 公证构建，内置单源 HTTPS 签名差分更新、升级前 SQLite 快照校验与失败自动回滚。

---

## 裁剪与移除清单（与上游 Orca 的差异）

Mygorca 在构建期（`ORCA_SELF_HOSTED=1` / `MYGORCA_SELF_HOSTED`）与运行期策略层（[`src/shared/self-hosted/feature-policy.ts`](src/shared/self-hosted/feature-policy.ts)）统一移除以下内置冗余组件与官方云端依赖，并确保不会向 `*.orca.dev` / `*.onorca.dev` 发起任何自动请求：

| 已移除 / 禁用的内置能力                     | 裁剪范围（构建 / RPC / UI）                                                                                                                                                                                                                                                 | Mygorca 替代方案                                                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **内置浏览器与 Browser Use**                | 剔除 `agent-browser` 与 `browser-cookie-source-sites-worker`；禁用 `browser.*`、`desktopBrowserBridge.*`、`network.browserTunnel`；锁定 `agentBrowserUseEnabled: false` 并隐藏设置与引导卡片（保留远程端口回环转发隧道）                                                    | macOS 独立安装 **Ego Lite**（`ego-browser` Skill），在设置页可检测状态                                         |
| **内置 Computer Use**                       | 剔除 `computer-sidecar` 与 `computer-use-*` 原生运行时；禁用 `computer.*` RPC；屏蔽内置 `orca-computer-use` Skill 与权限引导入口                                                                                                                                            | macOS / Linux 独立安装 **Cua Driver**（`cua-driver`），负责原生 GUI 及 Linux 浏览器自动化                      |
| **内置本地语音模型（STT）**                 | 剔除 `transcribe-cpp` 与 `stt-worker`；禁用 `speech.*`、模型下载与本地录音；Android 打包移除 `RECORD_AUDIO` / `MODIFY_AUDIO_SETTINGS` 权限与内置听写                                                                                                                        | macOS 使用**外部语音输入法热键触发器**（`purego` + `CGEvent`，支持自定义快捷键）；Android 使用系统输入法语音键 |
| **AI 提供商托管账号与用量轮询**             | 跳过提供商多账号切号服务、`usage-scan-worker` 与全部限额/用量轮询；禁用 `accounts.*`、`usage.*`、`rateLimits.*` 并隐藏账号设置与状态栏用量条（保留默认 `~/.codex` 会话恢复）                                                                                                | 使用**多套 Claude Code Profile**（共享 `~/.claude` + 密封凭据）及各 CLI 原生环境变量                           |
| **遥测、诊断上传与官方反馈**                | 短路 PostHog 遥测；禁用 `telemetry.*`、`feedback.*`、崩溃/诊断包上传、隐私设置页与 Agent CLI 后台自动更新检查；Android 禁用官方反馈与商店更新提示                                                                                                                           | 保留本地日志自查与自建 HTTPS 差分更新源                                                                        |
| **官方云端分享、托管 OAuth 与默认推送兜底** | 禁用技能云分享（`skills.share`）、Bot 云分享（`bots.share` / `bots.teamShares`）、Artifact 云发布（`artifacts.*`）、官方消息云网关（`connectorCloud.*`）与官方代管 OAuth（`bots.tools.*` / `mcpServers.signIn.*`）；Push 网关留空时直接禁用推送，绝不回落 `push.onorca.dev` | 保留本地 Skills 与本地预览；推送按需部署自建 `cloud/apps/push` + `--with-fcm` APK                              |

### 外部替代工具安装（不内嵌进安装包）

```sh
# macOS 网页与前端自动化（Ego Lite + ego-browser Skill）
npx skills add citrolabs/ego-lite

# macOS / Linux 原生 GUI 自动化（Cua Driver）
/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"
```

安装后可在 Mygorca **设置 → 高级 → External Tools** 中一键检测本机及远端主机状态，并复制推荐的 `CLAUDE.md` / `AGENTS.md` 路由规则（亦见 [docs/self-hosted/README.md](docs/self-hosted/README.md#agent-外部工具)）。

---

## 总体架构

```mermaid
flowchart LR
    subgraph MacDesktop["macOS arm64 桌面端 (Mygorca.app)"]
        WV["WKWebView\n(Web 前端 + Mygorca 品牌层)"]
        Shell["MyGo 薄壳\n窗口 / 托盘 / 菜单 / 热键 / 签名更新"]
        LocalOrcad["本机 orcad (Bun + --smol)\n静态资源 / 加密 RPC / 代理 / Relay 客户端"]
        WV <-->|受限原生桥| Shell
        WV <-->|同源加密 RPC| LocalOrcad
        Shell <-->|0600 Unix 域套接字| LocalOrcad
    end

    subgraph SelfHosted["自建服务端 (cloud/self-hosted)"]
        Caddy["Caddy 同源 HTTPS"]
        Auth["relay-auth (管理员密钥 / OIDC + 无头审批)"]
        Relay["cloud/apps/relay (combined + SQLite)"]
        Push["cloud/apps/push (可选 FCM)"]
        Caddy --> Auth
        Caddy --> Relay
        Caddy --> Push
    end

    subgraph Headless["无头执行主机 (macOS arm64 / Linux x64)"]
        RemoteOrcad["orcad 无头服务"]
    end

    subgraph Android["Android 客户端 (com.mygorca.app)"]
        RN["Mygorca APK (扫码配对 / 可选 FCM)"]
    end

    LocalOrcad <-->|WSS + E2EE v2| Caddy
    RemoteOrcad <-->|主动外连 WSS + E2EE v2| Caddy
    RN <-->|WSS + E2EE v2| Caddy
```

---

## 快速开始

### 1. 部署自建服务端（Relay + Auth + 可选 Push）

```sh
cd cloud/self-hosted
cp .env.example .env && chmod 600 .env
# 填写 ORCA_DOMAIN、ORCA_AUTH_EMAIL、ORCA_AUTH_ADMIN_SECRET、ORCA_RELAY_ASSIGNMENT_SIGNING_KEY
docker compose -f compose.yaml up -d --build --wait
```

启用可选 Android FCM 推送时同时加载 `compose.push.yaml` 与 `--profile push`，详见 [cloud/self-hosted/README.md](cloud/self-hosted/README.md)。

### 2. 构建 macOS 桌面端（`Mygorca.app`）与无头主机包

```sh
export ORCA_BACKGROUND_LAUNCH=1 ORCA_SELF_HOSTED=1 ORCAD_OMIT_AGENT_BROWSER=1
pnpm run build:cli
pnpm run build:mobile-web
pnpm run build:web
ORCAD_BUN_EXECUTABLE="$PWD/node_modules/.bin/bun" pnpm run build:orcad:bun
export MYGORCA_HOST="$PWD/out/orcad-bun" MYGORCA_WEB="$PWD/out/web"
node config/scripts/native-build/macos/build-socket-owner-macos.mjs
cp native/socket-owner-macos/.build/release/orca-socket-owner "$MYGORCA_HOST/"
node config/scripts/mygorca/stage.mjs --check
node config/scripts/mygorca/package-host.mjs

# 首次本地自签名初始化证书：加 --init-key；后续直接：
node mygo-desktop/package.mjs --self-signed
```

详细构建、升级、配对与运维说明见 [docs/self-hosted/README.md](docs/self-hosted/README.md) 与 [mygo-desktop/README.md](mygo-desktop/README.md)。

### 3. 构建 Android APK（`com.mygorca.app`）

```sh
# 默认无 FCM 离线推送版（首次签名加 --init-key）
bash mobile/scripts/build-mygorca-apk.sh

# 带自建 Firebase FCM 推送版
bash mobile/scripts/build-mygorca-apk.sh --with-fcm /path/to/google-services.json
```

详见 [mobile/README.md](mobile/README.md)。

---

## 文档导航

| 文档                                                                               | 内容                                                                 |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [docs/self-hosted/README.md](docs/self-hosted/README.md)                           | Mygorca 构建、登录配对、代理、Claude Profile、外部工具与发布验收总览 |
| [mygo-desktop/README.md](mygo-desktop/README.md)                                   | macOS MyGo 原生壳架构、Unix 控制通道、外部语音热键、签名与差分更新   |
| [docs/self-hosted/host.md](docs/self-hosted/host.md)                               | 无头宿主机（macOS / Linux）安装、验签、systemd/launchd 运行与升级    |
| [docs/self-hosted/personal-release.md](docs/self-hosted/personal-release.md)       | 个人签名更新源（Ed25519 + 单源 HTTPS）制作与离线审核流程             |
| [docs/self-hosted/seams.md](docs/self-hosted/seams.md)                             | 上游接口耦合点登记表与合并追更回归流程                               |
| [docs/self-hosted/desktop-performance.md](docs/self-hosted/desktop-performance.md) | Electron vs MyGo 桌面端 AB/BA 实测记录与 `orcad` 内存优化结果        |
| [docs/self-hosted/delta-benchmark.md](docs/self-hosted/delta-benchmark.md)         | Bun 单文件 vs Node/Bun 拆分打包的差分体积与启动耗时实测              |
| [cloud/self-hosted/README.md](cloud/self-hosted/README.md)                         | Docker Compose + Caddy 自建 Relay / Auth / Push 部署与运维           |
| [cloud/apps/relay-auth/README.md](cloud/apps/relay-auth/README.md)                 | 自建单租户认证服务、OIDC 与无头审批协议契约                          |
| [mobile/README.md](mobile/README.md)                                               | Mygorca Android APK 构建、权限校验与移动端开发指南                   |
| [AGENTS.md](AGENTS.md)                                                             | 本仓库工程规范、检查命令、边界约定与 Agent 自动化规则                |

---

## 上游归属与许可

本项目基于 [stablyai/orca](https://github.com/stablyai/orca)（MIT License）构建，遵循「轻补丁短路、保留上游内部标识符」策略以便持续追更上游。完整许可条款见 [LICENSE](LICENSE)。

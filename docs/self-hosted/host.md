# Mygorca 无头宿主验证版

本压缩包供隔离验证，尚未通过正式发布验收。选择与你的系统一致的包。`darwin-arm64` 适用于 Apple Silicon，`linux-x64-glibc` 适用于使用 glibc 的 Linux amd64。请保留完整目录及执行权限。宿主自带运行时，命令行工具需要 Node.js 24。

## 安装与升级前验签

自托管 `orcad` 只支持手动升级。即使在 Linux x64 上由 supervisor 管理，也不注册上游发布源；`updater.getStatus` 返回 `automatic: false`、`manualOnly: true`，检查、下载和安装请求均返回 `remote_update_manual_required`。这不影响 MyGo 桌面应用自身的更新流程。

从可信源码取得独立脚本 `config/scripts/mygorca/host-signature.mjs`。通过已验证的独立渠道确认发布者公钥指纹、四段发布版本和预期的 16 位构建号。不要从待验包、同目录的签名文件或下载页直接采信这些值。升级时对照现有版本，拒绝意外降级。脚本按提供的预期值核对，不保存升级历史。

将压缩包和原始的同名 `.tar.gz.sig.json` 放入仅当前用户可写的目录。在该目录运行下列命令。先设置 `VERIFIER` 为可信脚本的完整路径，设置 `BUILD`、`VERSION` 和 `PIN` 为已确认的值，按目标机器修改 `TARGET`。

```sh
TARGET=darwin-arm64
ARCHIVE="Mygorca-host-${TARGET}-${BUILD}.tar.gz"
node "$VERIFIER" verify "$ARCHIVE" "$TARGET" "$BUILD" "$VERSION" "$PIN"
```

脚本使用 Node.js 24.2 或更高版本和系统 `/usr/bin/tar`，检查 Ed25519 公钥指纹、签名、文件名、大小、SHA-256、发布版本及包内的 `.server-target` 和 `.build-hash`。签名和验签都会读取包内的 `orcad`，要求文件非空且 SHA-256 前 16 位与构建号一致。宿主内部的 `.version` 单独记录运行时版本。仅当命令退出码为零且输出 `Verified` 时继续。解压到新的空目录，进入包内目录，运行 `shasum -a 256 -c SHA256SUMS` 或 `sha256sum -c SHA256SUMS`。升级前停止旧实例并备份数据，校验失败时保留旧版本。

### 仅供自行发布者

在可信签名机首次运行 `node "$VERIFIER" init`，保存输出的指纹（公钥 SPKI DER 的 SHA-256）。加密备份 `~/.mygorca/host-signing/private.pem`，目录权限为 `0700`，私钥权限为 `0600`。私钥不随软件分发。仅签署自己已验证的最终构建，使用 `node "$VERIFIER" sign "$ARCHIVE" "$TARGET" "$BUILD" "$VERSION"` 生成签名，再用上面的命令验签。初始化和签名均拒绝覆盖已有文件。更换密钥时需独立重新确认指纹。CI 临时密钥仅用于验证流程。

## 启动

先部署自建登录和 Relay 服务。下面的示例使用同一 HTTPS 域名。把 `relay.example.org` 换成你自己的主机名。服务证书须受客户端信任。使用普通用户和独立数据目录，确保没有其他实例正在访问该目录。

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

宿主在前台运行，仅监听本机回环地址。第二个终端使用同一用户，进入同一目录，设置相同的六个环境变量。先登录，再按需生成邀请。

```sh
node out/cli/index.js auth login
node out/cli/index.js auth status
node out/cli/index.js pair --mobile --relay
```

在浏览器核对审批域名和短码后确认登录。用 Mygorca Android 扫描手机二维码或粘贴邀请码。桌面另用 `node out/cli/index.js pair --relay` 生成专用邀请，通过私密文件导入。不要将邀请码复制到日志、聊天或工单。

用 `node out/cli/index.js pair devices` 查看设备。确认需要撤销的设备 ID 后，使用 `node out/cli/index.js pair revoke <id>` 撤销。停止服务前先结束活跃任务，在宿主终端按 Ctrl+C，等待正常退出。保留数据目录和系统凭据，避免覆盖其他版本写入的数据。

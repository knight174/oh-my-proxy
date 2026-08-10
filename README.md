# Oh My Proxy

本地开发用 HTTP 反向代理，用于把前端请求转发到远端目标服务，并自动注入 CORS 响应头解决跨域问题。

当前桌面客户端版本：`1.3.3`。

## 适用场景

- 前端本地开发时，需要调用远端后端 API 并绕过浏览器 CORS 限制。
- 需要通过公司/本地代理访问外部网络目标服务。

## 安装依赖

```bash
npm install
```

## 启动服务

```bash
node proxy.js
```

服务默认只监听 `127.0.0.1:5003`。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `TARGET_URL` | `https://api.example.com` | 目标服务地址 |
| `HTTPS_PROXY` | `http://127.0.0.1:8080` | 上游 HTTP/HTTPS 代理地址 |
| `PORT` | `5003` | 本地监听端口 |

示例：

```bash
TARGET_URL=https://example.com HTTPS_PROXY=http://your-proxy:8080 PORT=5004 node proxy.js
```

## 使用方式

启动代理后，把前端请求的 API 地址改为：

```text
http://localhost:5003
```

默认代理路径为 `/api/*`，可在配置中按需增删。

将 `HTTPS_PROXY` 设为空字符串可直接连接目标，不经过上游代理：

```bash
HTTPS_PROXY= node proxy.js
```

例如：

```text
https://api.example.com/api/health   ->   http://localhost:5003/api/health
```

## 一键启停（可选）

如果你使用 zsh，可以把 `proxy` 函数加入 `~/.zshrc`，实现 `proxy start/stop/restart/status` 后台管理代理。详见 [docs/CLI.md](./docs/CLI.md)。

## 桌面客户端

`proxy.js` 仍然是独立 CLI 入口；桌面客户端基于 Tauri。

```bash
npm install
npm run tauri:dev
```

构建当前平台安装包：

```bash
npm run tauri:build
```

客户端支持：

- 多个配置档案：独立管理目标、端口、路径和 Header，可同时运行不同端口的代理
- 单档案导入/导出，便于团队共享代理规则；Cookie、Authorization 等敏感请求头仅导出字段名称，值为空
- 图形化配置目标服务、上游代理与监听端口
- 增删代理路径，可按需匹配目标服务的 API
- 分区展示内置 CORS 响应头和用户自定义响应头
- 配置自定义请求头与响应头；可按目标 API 调整预检相关 CORS Header，来源与凭据策略由代理管理；Cookie、Authorization 等敏感请求头使用系统安全存储
- 从浏览器 DevTools 复制的 cURL 中选择导入请求头；命令仅解析、不执行
- 一键启停；运行中的档案可“应用并重启”，已停止的档案可单独保存
- 请求日志（内存中最多保留 500 条）
- 系统托盘后台运行
- 未保存改动按档案保留为本次运行的草稿；显式保存后才写入配置
- 应用启动时恢复上次仍处于运行状态的档案

关闭窗口只会隐藏到系统托盘；需要完全停止时，请在界面中停止代理或通过托盘菜单退出应用。

界面设计说明见 [docs/DESIGN.md](./docs/DESIGN.md)。

代理路径必须以 `/` 开头，支持路径模式，例如 `/health`、`/api/*`。

至少保留一个路径。修改运行中的档案后点击“应用并重启”生效；停止中的档案点击“保存配置”即可。

检查当前平台的 Tauri 未安装应用目录：

```bash
npm run tauri:build -- --debug --bundles app
```

生成当前平台的 Tauri 安装包：

```bash
npm run tauri:build
```

本地构建产物位于 `src-tauri/target/**/release/bundle/`。应用名为 `Oh My Proxy`，appId/Bundle ID 为 `com.miaoosi.proxy`。macOS 与 Windows 安装包建议分别在对应操作系统或 CI Runner 上构建；面向团队正式分发时还应配置两个平台的代码签名。

正式发布前建议为 macOS 安装包配置 Apple Developer ID 签名与公证，并为 Windows 安装包配置代码签名。当前 GitHub Release 中的社区构建包尚未签名，macOS 首次打开可能被 Gatekeeper 拦截，见下方说明。

应用图标资源位于 `build/`：`icon.icns` 用于 macOS 安装包，`icon.ico` 用于 Windows 安装包，`icon.png` 用于开发模式窗口和 macOS Dock 图标，`icon.svg` 是可编辑源稿。

Tauri 托盘图标和菜单由 `src-tauri/src/lib.rs` 创建；档案子菜单提供启动/停止和打开配置操作。

### 自动打包 macOS / Windows 安装包

仓库的 GitHub Actions（`.github/workflows/release.yml`）会在推送 tag 后使用 Tauri，
分别构建 macOS arm64 和 Windows x64，并自动创建 GitHub Release。当前暂不构建 Intel
macOS（x64）版本。构建任务
会先运行 Node 测试，再上传 Tauri 安装包。

```bash
git add .
git commit -m "chore: release Tauri desktop bundles"
git tag vX.Y.Z
git push origin main vX.Y.Z
```

等待 Actions 跑完后，即可在仓库的 **Releases** 页面下载：

- macOS arm64：Tauri DMG 安装包
- Windows x64：NSIS `setup.exe` 安装程序

发布流水线通过 `--bundles` 只构建并上传上述最终安装包；GitHub 自动生成的 Source code 压缩包仍会保留。

手动触发构建也可在 Actions 页面点击 **Run workflow**。

#### macOS：安装包无法打开

未签名的 macOS 安装包在打开时可能提示「无法打开，因为无法验证开发者」或「已损坏」。可先将应用拖入「应用程序」，再在终端执行：

```bash
xattr -cr "/Applications/Oh My Proxy.app"
```

## 日志输出

启动后，控制台会输出请求日志：

```text
[2026-07-09T12:34:56.789Z] POST /api/health
[2026-07-09T12:34:56.989Z] POST /api/health -> 200 (200ms)
```

## 项目结构

```text
oh-my-proxy/
├── build/
│   ├── icon.icns       # macOS package icon
│   ├── icon.ico        # Windows package icon
│   ├── icon.png        # Development app icon
│   └── icon.svg        # Editable icon source
├── desktop/
│   ├── index.html      # Tauri 前端入口
│   └── renderer/       # 原生 HTML/CSS/JS 界面和 Tauri bridge
├── src-tauri/
│   ├── src/lib.rs      # Tauri 命令、托盘和配置生命周期
│   ├── src/proxy.rs    # Rust 代理服务器
│   └── src/secret_store.rs # 系统 Keychain/Credential Manager
├── lib/proxy-server.js # CLI 代理核心
├── docs/
│   ├── ARCHITECTURE.md   # 架构说明
│   ├── CLI.md            # zsh 一键启停脚本
│   └── DESIGN.md         # 桌面端 UI 设计系统
├── proxy.js              # 主程序
├── test/                  # 代理核心自动化测试
├── package.json
└── package-lock.json
```

更多实现细节请查看 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

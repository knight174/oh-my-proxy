# 架构说明

`Oh My Proxy` 是一个面向本地开发的 HTTP 反向代理，提供命令行入口和 Tauri 桌面客户端。
桌面端的代理、配置、托盘和安全存储均由 Rust 负责。

## 整体结构

```mermaid
flowchart LR
    Browser[前端应用] -->|127.0.0.1:5003| Core[共享代理核心]
    CLI[proxy.js CLI] --> Core
    UI[Tauri WebView] -->|Tauri commands/events| Rust[Tauri Rust backend]
    Rust --> Proxy[Rust proxy server]
    CLI[proxy.js CLI] --> NodeCore[Node proxy core]
    Proxy -->|可选 HTTP proxy| Upstream[上游代理]
    Upstream --> Target[目标服务]
    Proxy --> Target
    Target -->|注入 CORS 与自定义响应头| Browser
```

## 目录与职责

```text
oh-my-proxy/
├── desktop/
│   ├── index.html              # Tauri 前端入口
│   └── renderer/               # 配置、状态、日志、cURL 解析和 Tauri bridge
├── src-tauri/
│   ├── src/lib.rs              # Tauri commands、托盘和生命周期
│   ├── src/proxy.rs            # Rust 代理服务器
│   ├── src/store.rs            # 配置持久化
│   └── src/secret_store.rs     # 系统安全存储
├── lib/proxy-server.js         # CLI 代理核心
├── test/
│   ├── proxy-server.test.js    # 配置校验与代理集成测试
│   └── curl-parser.test.js     # cURL 请求头解析测试
├── docs/
│   ├── ARCHITECTURE.md
│   ├── CLI.md
│   └── DESIGN.md             # 桌面端 UI 设计系统
├── proxy.js                    # 独立命令行入口
└── package.json                # 运行、测试和打包配置
```

## 代理核心

`lib/proxy-server.js` 导出：

- `createProxyServer(config, hooks)`：创建可启动、停止的代理实例。
- `normalizeConfig(config)`：合并默认值并校验 URL、端口、监听地址和响应头。
- `DEFAULT_CONFIG`：默认目标、上游代理、监听端口、路径和响应头。
- `DEFAULT_RESPONSE_HEADERS`：默认注入的 CORS 响应头。

请求处理过程：

1. Express 只监听 `127.0.0.1`，避免代理端口暴露到局域网。
2. 日志中间件记录请求方法、URL、状态码和耗时。
3. 请求匹配用户配置的任一代理路径后进入代理中间件。
4. 请求按配置直连目标，或经 `HttpsProxyAgent` 访问上游代理。
5. 响应注入内置 CORS Header；自定义响应头可追加，也可覆盖 CORS 能力相关的 Header（允许方法、允许请求头、暴露头和预检缓存时间）。动态来源与凭据 Header 仍由代理管理。
6. 代理错误统一返回 HTTP `502` 和 JSON 错误信息。

自定义响应头会校验 Header 名称，并拒绝值中的回车或换行，防止响应头注入。
代理路径会去除首尾空白并自动去重；路径必须以 `/` 开头，且不能包含查询参数、
锚点或换行符。

## Tauri 桌面客户端

桌面端使用 Tauri 2，应用标识为：

| 项目 | 值 |
| --- | --- |
| 应用名 | `Oh My Proxy` |
| appId / Bundle ID | `com.miaoosi.proxy` |
| Rust 入口 | `src-tauri/src/lib.rs` |
| 前端入口 | `desktop/index.html` |
| 当前版本 | `1.3.2` |

### 进程边界

- Rust 后端负责代理服务、配置文件、系统托盘和应用生命周期。
- WebView 只通过 Tauri commands/events 与后端通信，不直接访问文件系统或 Node.js。
- `desktop/renderer/tauri-bridge.js` 保持界面逻辑与运行时解耦。

### 配置界面

- 配置以档案（Profile）组织；每个档案可独立启动和停止，多个档案可同时运行，但本地监听端口必须不同。
- 代理路径以列表形式管理，可按需增加和删除。
- 内置响应头单独只读展示，不会写入用户配置。
- 自定义请求头会在转发到目标服务前注入；自定义响应头可独立编辑。`Access-Control-Allow-Methods`、`Access-Control-Allow-Headers`、`Access-Control-Expose-Headers` 和 `Access-Control-Max-Age` 可按目标 API 调整；`Access-Control-Allow-Origin` 与 `Access-Control-Allow-Credentials` 由代理生成，不能覆盖。
- Cookie、Authorization、Proxy-Authorization 等敏感请求头使用系统 Keychain（macOS）或
  Credential Manager（Windows）保存；界面和普通配置文件均不保存明文。
- 自定义请求头支持从浏览器 DevTools 复制的 cURL 中选择导入。前端只解析 `-H`、`--header`、
  `-b` 与 `--cookie` 参数，不执行命令；敏感值在预览中遮蔽，导入后仍使用系统安全存储。
- `Host`、`Content-Length`、`Connection`、`Accept-Encoding` 等传输相关 Header 默认不选中，
  用户仍可在预览中显式选择。

界面视觉遵循 [docs/DESIGN.md](./DESIGN.md) 中的 Oh My Proxy Desktop UI 规范：左侧选择配置、
中间编辑、右侧观察日志，系统 UI 字体用于界面，等宽字体仅用于地址、路径和日志。

### 配置存储

桌面配置保存在 Tauri `app_config_dir` 下的 `config.json`。配置文件包含版本号、档案列表、
活动档案 ID 和上次运行中的档案 ID；敏感 Header 值不写入该文件。实际目录由 Tauri 根据当前应用标识解析，不应依赖固定路径。

侧栏可将当前档案导出为可读 JSON，也可导入单个档案。Cookie、Authorization、Proxy-Authorization 等敏感请求头在导出文件中仅保留字段名称，值为空；导入时也会清空这些值。导入时可修改档案名称和端口，且不会自动启动代理。

客户端启动时会读取配置，并恢复上次仍处于运行状态的档案；关闭窗口后代理继续在托盘运行，
选择“退出”才会停止服务。

### 运行时行为

- 代理直接运行于 Tauri Rust 后端，不额外创建 Node 子进程。
- 界面使用原生 HTML/CSS/JavaScript，不引入前端框架运行时。
- `desktop/renderer/curl-parser.js` 是无依赖、跨平台的纯文本解析器，同时支持浏览器全局对象和 Node 测试加载。
- 后端和界面均最多保留最近 500 条日志。
- 界面通过 `requestAnimationFrame` 批量追加日志，减少频繁重排。
- 关闭窗口只隐藏到托盘；选择退出才结束应用。
- 每个档案可独立运行，只要监听端口不同即可同时运行。
- 未保存修改只保留在当前应用会话的档案草稿中，显式保存后才持久化。

## 配置项

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `target` | `https://api.example.com` | 目标服务 |
| `upstreamProxy` | 空字符串 | 可选上游代理；空字符串表示直连 |
| `host` | `127.0.0.1` | 固定为本机地址 |
| `port` | `5003` | 本地监听端口，仅允许 1024–65535 |
| `paths` | `/api/*` | 可增删的代理路径，至少保留一项 |
| `pathRewrite` | `{}` | 转发前执行的路径正则替换，例如 `{"^/endpoint":""}` 会移除 `/endpoint` 前缀 |
| `requestHeaders` | `{}` | 代理发往目标服务前追加或覆盖的请求头；Cookie 应配置在这里 |
| `responseHeaders` | `{}` | 用户追加的响应头；可覆盖 CORS 能力相关 Header，但不能覆盖由代理强制管理的 `Access-Control-Allow-Origin` 与 `Access-Control-Allow-Credentials` |

### cURL 请求头导入边界

- 只读取请求头和 Cookie 参数，不导入 URL、请求方法、请求体或查询参数。
- 不执行 cURL，也不调用 Shell、Perl 或 Python。
- Cookie 值保持原始编码，不自动 URL decode，避免改变认证语义。
- 同名 Header 按大小写不敏感合并，命令中最后出现的值生效。
- 导入只更新当前界面草稿，仍需使用现有“保存配置”或“应用并重启”流程持久化。

CLI 对应的环境变量：

| 环境变量 | 对应配置 |
| --- | --- |
| `TARGET_URL` | `target` |
| `HTTPS_PROXY` | `upstreamProxy` |
| `PORT` | `port` |

## 构建与分发

```bash
npm run tauri:dev                         # 开发运行
npm run tauri:build -- --debug --bundles app # 生成未安装应用目录
npm run tauri:build                       # 生成当前平台安装包
```

本地构建输出位于 `src-tauri/target/**/release/bundle/`：

- macOS：DMG 安装包
- Windows：NSIS `setup.exe` 安装程序

正式发布工作流显式使用 `--bundles dmg` / `--bundles nsis`，并仅上传这两个最终产物，避免发布 bundler 中间文件。

`.github/workflows/release.yml` 会在 tag 推送后自动构建 macOS arm64 和 Windows x64，
当前暂不构建 Intel macOS（x64）版本，并把 Tauri 产物上传到 GitHub Release。正式向团队分发前，应配置 Apple
Developer ID 和 Windows 代码签名证书；不要通过移除 quarantine 标记绕过未签名安装包的系统安全提示。

## 已知边界

- 所有代理路径当前共用一个目标服务，尚不支持多组 target。
- 只记录请求摘要，不记录请求头、请求体或响应体，避免泄漏敏感信息和额外内存开销。
- cURL 导入不是完整的 cURL/Postman 转换器，不处理请求体、证书、认证文件或其他命令参数。
- 这是本地开发工具，不提供远程访问、用户认证或多用户隔离。

# 一键启停 CLI（zsh）

把下面的 `proxy` 函数放进你的 `~/.zshrc`，即可通过 `proxy start/stop/restart/status` 在后台管理本地代理。

## 安装

复制以下代码到 `~/.zshrc` 末尾，然后执行 `source ~/.zshrc`。

```zsh
# proxy: 一键启停本地开发代理
# - proxy start   — 后台启动，端口被占会自动清理
# - proxy stop    — 优雅停止，兜底强杀端口残留
# - proxy restart — 重启
# - proxy status  — 查看运行状态
# - pid 文件 /tmp/proxy.pid，日志 /tmp/proxy.log
proxy() {
  # 请替换为你本机 proxy 项目的实际路径，或 export PROXY_PROJECT_DIR 到 ~/.zshrc
  local PROXY_DIR="${PROXY_PROJECT_DIR:-/path/to/proxy}"
  local PID_FILE="/tmp/proxy.pid"
  local LOG_FILE="/tmp/proxy.log"
  local PORT=5003

  case "${1:-status}" in
    start)
      if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
        echo "proxy 已在运行 (pid=$(cat "$PID_FILE"), 端口 $PORT)"
        return 0
      fi

      # 日志超过 1MB 就截断，避免无限膨胀
      if [ -f "$LOG_FILE" ]; then
        local log_size
        log_size=$(stat -f%z "$LOG_FILE" 2>/dev/null || echo 0)
        if [ "$log_size" -gt 1048576 ]; then
          : > "$LOG_FILE"
          echo "日志已超过 1MB，已截断"
        fi
      fi

      # 启动前先清理端口上的残留进程
      local leftover
      leftover=$(lsof -ti tcp:"$PORT" 2>/dev/null)
      if [ -n "$leftover" ]; then
        echo "清理端口 $PORT 残留进程: $leftover"
        echo "$leftover" | xargs kill -9 2>/dev/null
        sleep 0.3
      fi

      rm -f "$PID_FILE"
      cd "$PROXY_DIR" || return 1
      nohup node proxy.js > "$LOG_FILE" 2>&1 &
      echo $! > "$PID_FILE"
      sleep 1

      if kill -0 "$(cat "$PID_FILE")" 2>/dev/null && lsof -ti tcp:"$PORT" >/dev/null 2>&1; then
        echo "proxy 已启动 (pid=$(cat "$PID_FILE"), 端口 $PORT, 日志: $LOG_FILE)"
      else
        echo "proxy 启动失败，查看日志: $LOG_FILE"
        rm -f "$PID_FILE"
        return 1
      fi
      ;;

    stop)
      if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
        local pid
        pid=$(cat "$PID_FILE")
        kill "$pid"
        # 兜底强杀监听 5003 的进程
        sleep 0.3
        local leftover
        leftover=$(lsof -ti tcp:"$PORT" 2>/dev/null)
        [ -n "$leftover" ] && echo "$leftover" | xargs kill -9 2>/dev/null
        rm -f "$PID_FILE"
        echo "proxy 已停止 (pid=$pid)"
      else
        # 清理僵尸 pid 文件
        rm -f "$PID_FILE"
        # 兜底：直接杀端口占用
        local leftover
        leftover=$(lsof -ti tcp:"$PORT" 2>/dev/null)
        if [ -n "$leftover" ]; then
          echo "$leftover" | xargs kill -9 2>/dev/null
          echo "已清理端口 $PORT 上的残留进程: $leftover"
        else
          echo "proxy 未在运行"
        fi
      fi
      ;;

    restart)
      proxy stop
      proxy start
      ;;

    status|*)
      if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
        echo "proxy 运行中 (pid=$(cat "$PID_FILE"), 端口 $PORT)"
      else
        rm -f "$PID_FILE"
        echo "proxy 未运行"
      fi
      ;;
  esac
}
```

## 使用

```zsh
proxy start    # 后台启动
proxy stop     # 停止
proxy restart  # 重启
proxy status   # 查看状态（默认）
```

## 说明

- `pid` 文件：`/tmp/proxy.pid`
- 日志文件：`/tmp/proxy.log`
- 启动前会自动清理占用 `5003` 端口的残留进程
- 日志超过 1MB 会自动截断，防止磁盘无限增长
- 默认 `PROXY_DIR` 使用占位符 `/path/to/proxy`，使用前先替换为实际路径，或在 `~/.zshrc` 中 `export PROXY_PROJECT_DIR=/your/actual/path`

## 与 README 的关系

README 中保留了最基础的 `node proxy.js` 启动方式；本文件提供的是可选的本地开发工作流增强。

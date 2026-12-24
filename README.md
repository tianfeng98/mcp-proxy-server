# mcp-proxy-server

把只监听 `127.0.0.1` 的 MCP HTTP 服务（默认是 Pixso Desktop MCP）以流式反向代理的方式共享到局域网，供另一台电脑上的 Claude Code 等原生 MCP 客户端使用。

代理不解析、不改写 MCP 协议内容：`mcp-session-id`、`MCP-Protocol-Version`、SSE 通知流都原样透传，多会话由上游自己管理。

## 快速开始

```bash
bun install
cp .env.example .env   # 填写必要配置
bun run index.ts
```

也可以不创建 `.env`，直接通过环境变量或命令行参数提供配置，例如：

```bash
bun run index.ts \
  --host 0.0.0.0 \
  --port 3668 \
  --upstream-url http://127.0.0.1:3667/mcp \
  --log-dir log
```

启动后会打印本机与局域网地址，例如：

```
MCP proxy listening on 0.0.0.0:3668
  Upstream: http://127.0.0.1:3667/mcp
  Auth:     disabled
  Local:    http://127.0.0.1:3668/mcp
  LAN:      http://10.0.1.157:3668/mcp
```

开发时可用 `bun run dev`（文件变化自动重启）。

## 打包为可执行程序

```bash
bun run build
```

会在 `dist/mcp-proxy-server` 生成当前平台的可执行文件（Windows 下为 `dist/mcp-proxy-server.exe`），运行时不依赖 Bun：

```bash
./dist/mcp-proxy-server
```

需要交叉编译到其他平台时，可直接指定 Bun 的 target，例如：

```bash
bun build --compile --target=bun-windows-x64 ./index.ts --outfile dist/mcp-proxy-server.exe
bun build --compile --target=bun-linux-x64 ./index.ts --outfile dist/mcp-proxy-server
```

## 配置方式

配置按以下优先级生效（高到低）：

1. 命令行参数
2. 环境变量
3. `.env` 文件（默认读取当前目录的 `.env`，可用 `--env-file <路径>` 指定其他文件）

没有内置默认值；缺少必要配置时会列出缺失项并报错退出。可用 `--help` 查看完整用法。

### 环境变量

| 变量 | 是否必填 | 说明 |
| --- | --- | --- |
| `HOST` | 是 | 监听地址，例如 `0.0.0.0` 或 `127.0.0.1` |
| `PORT` | 是 | 监听端口（1-65535） |
| `UPSTREAM_URL` | 是 | 上游 MCP 端点，例如 `http://127.0.0.1:3667/mcp` |
| `LOG_DIR` | 是 | 日志目录；请求/会话日志按天写入 `mcp-proxy-YYYY-MM-DD.log`，不打印到控制台 |
| `PROXY_TOKEN` | 否 | 非空则要求 `Authorization: Bearer <token>` |

### `.env` 文件

复制 `.env.example` 为 `.env` 并按需修改：

```dotenv
HOST=0.0.0.0
PORT=3668
UPSTREAM_URL=http://127.0.0.1:3667/mcp
LOG_DIR=log
# PROXY_TOKEN=your-token
```

支持 `#` 注释、`export KEY=VALUE` 以及单/双引号包裹的值。

### 命令行参数

| 参数 | 对应配置 |
| --- | --- |
| `--host <地址>` | `HOST` |
| `--port <端口>` | `PORT` |
| `--upstream-url <地址>` | `UPSTREAM_URL` |
| `--log-dir <目录>` | `LOG_DIR` |
| `--proxy-token <令牌>` | `PROXY_TOKEN` |
| `--env-file <路径>` | 指定 `.env` 文件路径 |
| `-h`, `--help` | 显示帮助 |

参数同时支持 `--key value` 与 `--key=value` 两种写法。

Windows PowerShell 下临时设置环境变量示例：

```powershell
$env:HOST = "0.0.0.0"
$env:PORT = "3668"
$env:UPSTREAM_URL = "http://127.0.0.1:3667/mcp"
$env:LOG_DIR = "log"
$env:PROXY_TOKEN = "your-token"
bun run index.ts
```

## 另一台设备上的 Claude Code

在另一台设备的 MCP 配置中填入（把地址换成本机启动时打印的 LAN 地址）：

```json
{
  "mcpServers": {
    "Pixso MCP": {
      "url": "http://10.0.1.157:3668/mcp",
      "headers": {}
    }
  }
}
```

或使用 Claude Code CLI：

```bash
claude mcp add --transport http "Pixso MCP" http://10.0.1.157:3668/mcp
```

启用 Token 后，配置里的 `headers` 改为：

```json
{
  "headers": {
    "Authorization": "Bearer <token>"
  }
}
```

## Windows 防火墙

如果另一台设备连不上，需要在管理员 PowerShell 中放行端口：

```powershell
netsh advfirewall firewall add rule name="MCP Proxy 3668" dir=in action=allow protocol=TCP localport=3668
```

本仓库不会自动修改防火墙。

## 健康检查

```bash
curl http://127.0.0.1:3668/health
# {"ok":true,"upstream":"http://127.0.0.1:3667/mcp"}
```

## 测试

```bash
bun test
```

## 安全提示

默认不启用鉴权：局域网内任何设备都能通过这个代理操作本机 Pixso（包括读取和修改设计稿）。共享到不可信网络前请设置 `PROXY_TOKEN`，并且不要把端口直接暴露到公网。

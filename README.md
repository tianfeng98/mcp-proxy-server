# mcp-proxy-server

把只监听 `127.0.0.1` 的 MCP HTTP 服务（默认是 Pixso Desktop MCP）以流式反向代理的方式共享到局域网，供另一台电脑上的 Claude Code 等原生 MCP 客户端使用。

代理不解析、不改写 MCP 协议内容：`mcp-session-id`、`MCP-Protocol-Version`、SSE 通知流都原样透传，多会话由上游自己管理。

## 快速开始

```bash
bun install
bun run src/index.ts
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

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3668` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `UPSTREAM_URL` | `http://127.0.0.1:3667/mcp` | 上游 MCP 端点 |
| `PROXY_TOKEN` | 空 | 非空则要求 `Authorization: Bearer <token>` |
| `LOG_DIR` | `log` | 日志目录；请求/会话日志按天写入 `mcp-proxy-YYYY-MM-DD.log`，不打印到控制台 |

Windows PowerShell 下临时设置示例：

```powershell
$env:PROXY_TOKEN = "your-token"
bun run src/index.ts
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

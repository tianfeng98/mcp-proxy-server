import { networkInterfaces } from "node:os";
import { formatUsage, loadConfig, type Config } from "./src/config.ts";
import { createLogger } from "./src/logger.ts";
import { createProxyHandler } from "./src/proxy.ts";

// 处理 --help / -h：打印用法后正常退出
const rawArgs = process.argv.slice(2);
if (rawArgs.includes("-h") || rawArgs.includes("--help")) {
  console.log(formatUsage());
  process.exit(0);
}

// 加载运行配置，缺少必要配置或配置非法时输出提示并退出
function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const config = loadConfigOrExit();
const handler = createProxyHandler(config);
// 创建日志写入器：日志按天写入日志目录，不在控制台打印会话信息
const logger = createLogger(config.logDir);

/** 为代理处理器增加请求日志记录的包装函数 */
function loggedHandler(request: Request): Promise<Response> {
  // 记录请求开始时间，用于计算耗时
  const startedAt = performance.now();
  const { pathname } = new URL(request.url);

  return handler(request)
    .then((response) => {
      // 优先从响应头获取会话 ID，其次从请求头获取
      const session =
        response.headers.get("mcp-session-id") ??
        request.headers.get("mcp-session-id");
      // 计算本次请求耗时（毫秒）
      const duration = Math.round(performance.now() - startedAt);
      const suffix = session ? ` session=${session}` : "";
      // 请求日志（含会话 ID）只写入日志文件，不输出到控制台
      logger.info(
        `${request.method} ${pathname} ${response.status} ${duration}ms${suffix}`,
      );
      return response;
    })
    .catch((error) => {
      // 处理异常时记录 500 日志到文件
      const duration = Math.round(performance.now() - startedAt);
      const reason = error instanceof Error ? error.message : String(error);
      logger.error(
        `${request.method} ${pathname} 500 ${duration}ms error=${reason}`,
      );
      throw error;
    });
}

// 启动 HTTP 代理服务器
let server: ReturnType<typeof Bun.serve>;
try {
  server = Bun.serve({
    hostname: config.host,
    port: config.port,
    // 关闭空闲超时，保证长连接 SSE 流不被断开
    idleTimeout: 0,
    fetch: loggedHandler,
  });
} catch (error) {
  // 启动失败时输出错误信息并退出进程
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to start on ${config.host}:${config.port}: ${message}`);
  process.exit(1);
  throw error;
}

// 实际监听端口（支持 PORT=0 时由系统分配）
const port = server.port ?? config.port;

/** 获取当前主机所有非内部 IPv4 网卡对应的局域网 MCP 地址 */
function lanUrls(port: number): string[] {
  const urls: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      // 仅收集非回环的 IPv4 地址
      if (address.family === "IPv4" && !address.internal) {
        urls.push(`http://${address.address}:${port}/mcp`);
      }
    }
  }
  return urls;
}

// 控制台仅打印启动信息与访问地址，不打印任何会话消息
console.log(`MCP proxy listening on ${config.host}:${port}`);
console.log(`  Upstream: ${config.upstreamUrl}`);
console.log(`  Auth:     ${config.token ? "Bearer token required" : "disabled"}`);
console.log(`  Local:    http://127.0.0.1:${port}/mcp`);

// 监听所有网卡时额外打印局域网访问地址
if (config.host === "0.0.0.0" || config.host === "::") {
  for (const url of lanUrls(port)) {
    console.log(`  LAN:      ${url}`);
  }
}

// 记录启动日志到日志文件
logger.info(
  `启动完成 host=${config.host} port=${port} upstream=${config.upstreamUrl} auth=${config.token ? "enabled" : "disabled"} logDir=${config.logDir}`,
);

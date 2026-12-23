/** 代理运行配置 */
export interface Config {
  /** 监听地址 */
  host: string;
  /** 监听端口 */
  port: number;
  /** 上游 MCP 端点地址 */
  upstreamUrl: string;
  /** 鉴权 Token，未设置时不启用鉴权 */
  token: string | undefined;
  /** 日志输出目录 */
  logDir: string;
}

/** 默认监听地址：所有网卡 */
const DEFAULT_HOST = "0.0.0.0";
/** 默认监听端口 */
const DEFAULT_PORT = 3668;
/** 默认上游 MCP 端点 */
const DEFAULT_UPSTREAM_URL = "http://127.0.0.1:3667/mcp";
/** 默认日志目录 */
const DEFAULT_LOG_DIR = "log";

/**
 * 从环境变量加载配置
 * @param env 环境变量对象，默认使用 process.env
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  // 读取监听地址
  const host = env.HOST?.trim() || DEFAULT_HOST;

  // 读取并校验端口范围
  const portRaw = env.PORT?.trim() || String(DEFAULT_PORT);
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${portRaw}`);
  }

  // 读取并校验上游地址格式
  const upstreamUrl = env.UPSTREAM_URL?.trim() || DEFAULT_UPSTREAM_URL;
  try {
    new URL(upstreamUrl);
  } catch {
    throw new Error(`Invalid UPSTREAM_URL: ${upstreamUrl}`);
  }

  // 读取鉴权 Token，空字符串视为未启用
  const token = env.PROXY_TOKEN?.trim() || undefined;

  // 读取日志目录，可通过环境变量 LOG_DIR 覆盖
  const logDir = env.LOG_DIR?.trim() || DEFAULT_LOG_DIR;

  return { host, port, upstreamUrl, token, logDir };
}

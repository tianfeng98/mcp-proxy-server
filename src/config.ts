import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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

/** 配置项对应的环境变量名 */
type ConfigKey = "HOST" | "PORT" | "UPSTREAM_URL" | "PROXY_TOKEN" | "LOG_DIR";

/** 必填配置项（PROXY_TOKEN 可选） */
const REQUIRED_KEYS: ConfigKey[] = ["HOST", "PORT", "UPSTREAM_URL", "LOG_DIR"];

/** 命令行参数与配置项、环境变量的对应关系 */
const CLI_OPTIONS: Record<string, ConfigKey> = {
  "--host": "HOST",
  "--port": "PORT",
  "--upstream-url": "UPSTREAM_URL",
  "--proxy-token": "PROXY_TOKEN",
  "--log-dir": "LOG_DIR",
};

/** 默认读取的 .env 文件路径 */
const DEFAULT_ENV_FILE = ".env";

/** 加载配置的可选参数（主要用于测试注入） */
export interface LoadConfigOptions {
  /** 环境变量对象，默认使用 process.env */
  env?: Record<string, string | undefined>;
  /** 命令行参数（不含 node/bun 与脚本路径），默认使用 process.argv.slice(2) */
  args?: string[];
  /** .env 文件路径；传 null 表示不读取 .env 文件 */
  envFile?: string | null;
}

/** 返回命令行帮助文本 */
export function formatUsage(): string {
  return [
    "用法: mcp-proxy-server [选项]",
    "",
    "选项:",
    "  --host <地址>           监听地址（必填，环境变量 HOST）",
    "  --port <端口>           监听端口（必填，环境变量 PORT）",
    "  --upstream-url <地址>   上游 MCP 端点（必填，环境变量 UPSTREAM_URL）",
    "  --proxy-token <令牌>    鉴权 Token（可选，环境变量 PROXY_TOKEN）",
    "  --log-dir <目录>        日志目录（必填，环境变量 LOG_DIR）",
    "  --env-file <路径>       指定 .env 文件（默认当前目录 .env）",
    "  -h, --help              显示帮助",
    "",
    "配置优先级: 命令行参数 > 环境变量 > .env 文件",
  ].join("\n");
}

/** 命令行解析结果 */
interface ParsedArgs {
  /** 命令行覆盖的配置项 */
  values: Partial<Record<ConfigKey, string>>;
  /** --env-file 指定的路径 */
  envFile?: string;
}

/**
 * 解析命令行参数，支持 `--key value` 与 `--key=value` 两种写法
 */
function parseArgs(args: string[]): ParsedArgs {
  const result: ParsedArgs = { values: {} };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    // 跳过帮助参数（由入口单独处理）
    if (arg === "-h" || arg === "--help") continue;

    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);

    // --env-file 单独处理
    if (name === "--env-file") {
      const value = inlineValue ?? args[++i];
      if (value === undefined || value.trim() === "") {
        throw new Error(`${name} 缺少参数值（使用 --help 查看用法）`);
      }
      result.envFile = value;
      continue;
    }

    const key = CLI_OPTIONS[name];
    if (!key) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }

    const value = inlineValue ?? args[++i];
    if (value === undefined) {
      throw new Error(`${name} 缺少参数值（使用 --help 查看用法）`);
    }
    result.values[key] = value;
  }

  return result;
}

/** 去掉值两侧成对引号并处理双引号内的常见转义 */
function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if (first === '"' && last === '"') {
      return value
        .slice(1, -1)
        .replace(/\\([nrt"\\])/g, (_m, ch: string) => {
          switch (ch) {
            case "n":
              return "\n";
            case "r":
              return "\r";
            case "t":
              return "\t";
            default:
              return ch;
          }
        });
    }
    if (first === "'" && last === "'") {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * 解析 .env 文件内容
 * 支持注释、空行、`export KEY=VALUE`、单双引号及值末尾的行内注释
 */
export function parseEnvFile(content: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const normalized = line.startsWith("export ")
      ? line.slice("export ".length).trim()
      : line;
    const eq = normalized.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid .env line: ${rawLine}`);
    }

    const key = normalized.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid .env key: ${key}`);
    }

    let rest = normalized.slice(eq + 1).trim();
    let value: string;
    if (rest.startsWith('"') || rest.startsWith("'")) {
      // 带引号的值：找到配对的闭合引号，其后允许注释
      const quote = rest[0]!;
      let end = -1;
      for (let i = 1; i < rest.length; i += 1) {
        if (rest[i] === quote && (quote === "'" || rest[i - 1] !== "\\")) {
          end = i;
          break;
        }
      }
      if (end === -1) {
        throw new Error(`Invalid .env line (unterminated quote): ${rawLine}`);
      }
      value = unquote(rest.slice(0, end + 1));
      const tail = rest.slice(end + 1).trim();
      if (tail && !tail.startsWith("#")) {
        throw new Error(`Invalid .env line: ${rawLine}`);
      }
    } else {
      // 未加引号的值：去掉空白后的行内注释
      const comment = rest.search(/\s+#/);
      if (comment !== -1) rest = rest.slice(0, comment).trim();
      value = rest;
    }

    values[key] = value;
  }

  return values;
}

/** 读取 .env 文件，文件不存在时按是否显式指定决定忽略或报错 */
function readEnvFile(path: string, explicit: boolean): Record<string, string> {
  const fullPath = resolve(path);
  if (!existsSync(fullPath)) {
    if (explicit) {
      throw new Error(`无法读取环境文件: ${path}`);
    }
    return {};
  }
  return parseEnvFile(readFileSync(fullPath, "utf8"));
}

/**
 * 从命令行参数、环境变量与 .env 文件加载配置
 * 优先级：命令行参数 > 环境变量 > .env 文件
 */
export function loadConfig(options: LoadConfigOptions = {}): Config {
  const env = options.env ?? process.env;
  const args = options.args ?? process.argv.slice(2);

  const parsedArgs = parseArgs(args);
  const cliEnvFile = parsedArgs.envFile;
  const envFileOption =
    options.envFile !== undefined
      ? options.envFile
      : cliEnvFile !== undefined
        ? cliEnvFile
        : DEFAULT_ENV_FILE;
  const envFileExplicit =
    options.envFile !== undefined
      ? options.envFile !== null
      : cliEnvFile !== undefined;

  const fileValues =
    envFileOption === null ? {} : readEnvFile(envFileOption, envFileExplicit);

  /** 按优先级取配置项原始值：CLI > 环境变量 > .env 文件 */
  const getValue = (key: ConfigKey): string | undefined => {
    const fromCli = parsedArgs.values[key];
    if (fromCli !== undefined) return fromCli;
    const fromEnv = env[key];
    if (fromEnv !== undefined) return fromEnv;
    return fileValues[key];
  };

  // 校验必填项，缺失时一次性列出所有缺少的配置
  const missing = REQUIRED_KEYS.filter((key) => !getValue(key)?.trim());
  if (missing.length > 0) {
    throw new Error(
      `缺少必要配置: ${missing.join(", ")}\n` +
        "请通过环境变量、.env 文件或命令行参数提供（--help 查看用法）。",
    );
  }

  const host = getValue("HOST")!.trim();

  // 读取并校验端口范围
  const portRaw = getValue("PORT")!.trim();
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${portRaw}`);
  }

  // 读取并校验上游地址格式
  const upstreamUrl = getValue("UPSTREAM_URL")!.trim();
  try {
    new URL(upstreamUrl);
  } catch {
    throw new Error(`Invalid UPSTREAM_URL: ${upstreamUrl}`);
  }

  // 鉴权 Token 可选，空字符串视为未启用
  const token = getValue("PROXY_TOKEN")?.trim() || undefined;

  // 日志目录为必填项
  const logDir = getValue("LOG_DIR")!.trim();

  return { host, port, upstreamUrl, token, logDir };
}

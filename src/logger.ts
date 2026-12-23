import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** 日志级别 */
export type LogLevel = "INFO" | "WARN" | "ERROR";

/** 日志写入器接口 */
export interface Logger {
  /** 写入普通信息日志 */
  info(message: string): void;
  /** 写入警告日志 */
  warn(message: string): void;
  /** 写入错误日志 */
  error(message: string): void;
}

/** 将日期格式化为 YYYY-MM-DD（使用本地时区，用于按天区分日志文件） */
function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 创建按天分文件的日志写入器
 * @param logDir 日志目录，默认由配置提供（log）
 */
export function createLogger(logDir: string): Logger {
  /** 记录已创建过的目录，避免重复 mkdir */
  let preparedDir: string | undefined;

  /** 写入单条日志到当天对应的日志文件 */
  function write(level: LogLevel, message: string): void {
    const now = new Date();
    const line = `[${now.toISOString()}] [${level}] ${message}\n`;

    try {
      // 首次写入或目录变化时确保目录存在
      if (preparedDir !== logDir) {
        mkdirSync(logDir, { recursive: true });
        preparedDir = logDir;
      }
      // 文件按天区分：<日志目录>/mcp-proxy-YYYY-MM-DD.log
      const filePath = join(logDir, `mcp-proxy-${formatDate(now)}.log`);
      appendFileSync(filePath, line, "utf8");
    } catch (error) {
      // 日志写入失败时仅在控制台输出错误原因，不输出业务日志内容
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`日志写入失败 (${logDir}): ${reason}`);
    }
  }

  return {
    info: (message: string) => write("INFO", message),
    warn: (message: string) => write("WARN", message),
    error: (message: string) => write("ERROR", message),
  };
}

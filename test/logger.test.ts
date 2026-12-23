import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../src/logger.ts";

test("writes session logs to daily log file instead of console", () => {
  // 创建临时日志目录
  const dir = mkdtempSync(join(tmpdir(), "mcp-proxy-log-"));
  try {
    const logger = createLogger(dir);
    logger.info("POST /mcp 200 5ms session=abc");
    logger.error("GET /mcp 500 3ms error=boom");

    // 日志文件按天命名
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const files = readdirSync(dir);
    expect(files).toEqual([`mcp-proxy-${date}.log`]);

    const content = readFileSync(join(dir, `mcp-proxy-${date}.log`), "utf8");
    expect(content).toContain("[INFO] POST /mcp 200 5ms session=abc");
    expect(content).toContain("[ERROR] GET /mcp 500 3ms error=boom");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

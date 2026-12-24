import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, parseEnvFile } from "../src/config.ts";

const BASE_ENV = {
  HOST: "127.0.0.1",
  PORT: "4000",
  UPSTREAM_URL: "http://10.0.1.10:3667/mcp",
  LOG_DIR: "logs",
};

test("requires all mandatory config items", () => {
  expect(() => loadConfig({ env: {}, args: [], envFile: null })).toThrow(
    "缺少必要配置: HOST, PORT, UPSTREAM_URL, LOG_DIR",
  );
});

test("reports only missing mandatory items", () => {
  expect(() =>
    loadConfig({
      env: { HOST: "127.0.0.1", PORT: " " },
      args: [],
      envFile: null,
    }),
  ).toThrow("缺少必要配置: PORT, UPSTREAM_URL, LOG_DIR");
});

test("reads overrides from env and trims token", () => {
  expect(
    loadConfig({
      env: {
        ...BASE_ENV,
        HOST: " 127.0.0.1 ",
        PROXY_TOKEN: " secret ",
      },
      args: [],
      envFile: null,
    }),
  ).toEqual({
    host: "127.0.0.1",
    port: 4000,
    upstreamUrl: "http://10.0.1.10:3667/mcp",
    token: "secret",
    logDir: "logs",
  });
});

test("token is optional and empty means disabled", () => {
  const config = loadConfig({ env: BASE_ENV, args: [], envFile: null });
  expect(config.token).toBeUndefined();
  expect(
    loadConfig({
      env: { ...BASE_ENV, PROXY_TOKEN: "   " },
      args: [],
      envFile: null,
    }).token,
  ).toBeUndefined();
});

test("rejects invalid port", () => {
  expect(() =>
    loadConfig({
      env: { ...BASE_ENV, PORT: "abc" },
      args: [],
      envFile: null,
    }),
  ).toThrow("Invalid PORT");
  expect(() =>
    loadConfig({
      env: { ...BASE_ENV, PORT: "70000" },
      args: [],
      envFile: null,
    }),
  ).toThrow("Invalid PORT");
});

test("rejects invalid upstream url", () => {
  expect(() =>
    loadConfig({
      env: { ...BASE_ENV, UPSTREAM_URL: "not a url" },
      args: [],
      envFile: null,
    }),
  ).toThrow("Invalid UPSTREAM_URL");
});

test("command line args override env and support --key=value", () => {
  expect(
    loadConfig({
      env: BASE_ENV,
      args: [
        "--host=0.0.0.0",
        "--port",
        "5000",
        "--upstream-url",
        "http://127.0.0.1:9000/mcp",
        "--proxy-token",
        "cli-token",
        "--log-dir=cli-logs",
      ],
      envFile: null,
    }),
  ).toEqual({
    host: "0.0.0.0",
    port: 5000,
    upstreamUrl: "http://127.0.0.1:9000/mcp",
    token: "cli-token",
    logDir: "cli-logs",
  });
});

test("supports configuring everything only by command line args", () => {
  expect(
    loadConfig({
      env: {},
      args: [
        "--host",
        "127.0.0.1",
        "--port",
        "3668",
        "--upstream-url",
        "http://127.0.0.1:3667/mcp",
        "--log-dir",
        "log",
      ],
      envFile: null,
    }),
  ).toEqual({
    host: "127.0.0.1",
    port: 3668,
    upstreamUrl: "http://127.0.0.1:3667/mcp",
    token: undefined,
    logDir: "log",
  });
});

test("rejects unknown args and missing values", () => {
  expect(() =>
    loadConfig({ env: BASE_ENV, args: ["--unknown"], envFile: null }),
  ).toThrow("未知参数: --unknown");
  expect(() =>
    loadConfig({ env: BASE_ENV, args: ["--port"], envFile: null }),
  ).toThrow("--port 缺少参数值");
  expect(() =>
    loadConfig({ env: BASE_ENV, args: ["--env-file"], envFile: null }),
  ).toThrow("--env-file 缺少参数值");
});

test("parseEnvFile supports comments, quotes and export", () => {
  expect(
    parseEnvFile(
      [
        "# comment",
        "",
        "HOST=127.0.0.1",
        "export PORT=3668 # inline comment",
        'UPSTREAM_URL="http://127.0.0.1:3667/mcp" # trailing',
        "PROXY_TOKEN='a # b'",
        'LOG_DIR="log\\nfile"',
        "EMPTY=",
      ].join("\n"),
    ),
  ).toEqual({
    HOST: "127.0.0.1",
    PORT: "3668",
    UPSTREAM_URL: "http://127.0.0.1:3667/mcp",
    PROXY_TOKEN: "a # b",
    LOG_DIR: "log\nfile",
    EMPTY: "",
  });
});

test("parseEnvFile rejects malformed lines", () => {
  expect(() => parseEnvFile("NOT A LINE")).toThrow("Invalid .env line");
  expect(() => parseEnvFile('A="unterminated')).toThrow(
    "Invalid .env line (unterminated quote)",
  );
  expect(() => parseEnvFile("1KEY=value")).toThrow("Invalid .env key");
});

test("loads values from .env file with env and CLI priority", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-proxy-config-"));
  try {
    const envFile = join(dir, "custom.env");
    writeFileSync(
      envFile,
      [
        "HOST=0.0.0.0",
        "PORT=3668",
        "UPSTREAM_URL=http://file:3667/mcp",
        "LOG_DIR=file-logs",
        "PROXY_TOKEN=file-token",
      ].join("\n"),
    );

    // .env 提供全部必填项
    expect(
      loadConfig({ env: {}, args: ["--env-file", envFile] }),
    ).toEqual({
      host: "0.0.0.0",
      port: 3668,
      upstreamUrl: "http://file:3667/mcp",
      token: "file-token",
      logDir: "file-logs",
    });

    // 环境变量覆盖 .env，命令行覆盖环境变量
    expect(
      loadConfig({
        env: { PORT: "4000", LOG_DIR: "env-logs" },
        args: ["--env-file", envFile, "--port", "5000", "--log-dir", "cli-logs"],
      }),
    ).toEqual({
      host: "0.0.0.0",
      port: 5000,
      upstreamUrl: "http://file:3667/mcp",
      token: "file-token",
      logDir: "cli-logs",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit missing env file errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-proxy-config-"));
  try {
    expect(() =>
      loadConfig({
        env: BASE_ENV,
        args: ["--env-file", join(dir, "missing.env")],
      }),
    ).toThrow("无法读取环境文件");

    expect(() =>
      loadConfig({
        env: BASE_ENV,
        args: [],
        envFile: join(dir, "missing.env"),
      }),
    ).toThrow("无法读取环境文件");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing default .env is ignored when config comes from env", () => {
  expect(() =>
    loadConfig({ env: BASE_ENV, args: [], envFile: ".env.not-exists" }),
  ).toThrow("无法读取环境文件");

  // 默认 .env 不存在时不应报错
  const dir = mkdtempSync(join(tmpdir(), "mcp-proxy-config-"));
  const prevCwd = process.cwd();
  try {
    process.chdir(dir);
    expect(loadConfig({ env: BASE_ENV, args: [] }).host).toBe("127.0.0.1");
  } finally {
    process.chdir(prevCwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

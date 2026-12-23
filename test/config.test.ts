import { expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";

test("uses defaults", () => {
  expect(loadConfig({})).toEqual({
    host: "0.0.0.0",
    port: 3668,
    upstreamUrl: "http://127.0.0.1:3667/mcp",
    token: undefined,
    logDir: "log",
  });
});

test("reads overrides and trims token", () => {
  expect(
    loadConfig({
      HOST: "127.0.0.1",
      PORT: "4000",
      UPSTREAM_URL: "http://10.0.1.10:3667/mcp",
      PROXY_TOKEN: " secret ",
      LOG_DIR: " custom-logs ",
    }),
  ).toEqual({
    host: "127.0.0.1",
    port: 4000,
    upstreamUrl: "http://10.0.1.10:3667/mcp",
    token: "secret",
    logDir: "custom-logs",
  });
});

test("rejects invalid port", () => {
  expect(() => loadConfig({ PORT: "abc" })).toThrow("Invalid PORT");
  expect(() => loadConfig({ PORT: "70000" })).toThrow("Invalid PORT");
});

test("rejects invalid upstream url", () => {
  expect(() => loadConfig({ UPSTREAM_URL: "not a url" })).toThrow(
    "Invalid UPSTREAM_URL",
  );
});

test("empty token means disabled", () => {
  expect(loadConfig({ PROXY_TOKEN: "   " }).token).toBeUndefined();
});

test("uses default log dir when LOG_DIR is empty", () => {
  expect(loadConfig({ LOG_DIR: "   " }).logDir).toBe("log");
});

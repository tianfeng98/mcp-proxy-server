import { expect, test } from "bun:test";
import {
  CORS_HEADERS,
  filterRequestHeaders,
  filterResponseHeaders,
  isAuthorized,
} from "../src/proxy.ts";

const requestWith = (headers: Record<string, string>) =>
  new Request("http://proxy.local/mcp", { headers });

test("authorization is disabled without token", () => {
  expect(isAuthorized(requestWith({}), undefined)).toBe(true);
});

test("rejects missing, malformed and wrong tokens", () => {
  expect(isAuthorized(requestWith({}), "secret")).toBe(false);
  expect(isAuthorized(requestWith({ authorization: "secret" }), "secret")).toBe(false);
  expect(isAuthorized(requestWith({ authorization: "Bearer wrong" }), "secret")).toBe(false);
});

test("accepts bearer token with any scheme casing", () => {
  expect(isAuthorized(requestWith({ authorization: "Bearer secret" }), "secret")).toBe(true);
  expect(isAuthorized(requestWith({ authorization: "bearer secret" }), "secret")).toBe(true);
});

test("request headers drop host, authorization, hop-by-hop and accept-encoding", () => {
  const out = filterRequestHeaders(
    new Headers({
      host: "10.0.1.157:3668",
      authorization: "Bearer secret",
      connection: "keep-alive",
      "content-length": "10",
      "transfer-encoding": "chunked",
      "keep-alive": "timeout=5",
      "proxy-authorization": "x",
      "accept-encoding": "gzip",
      expect: "100-continue",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-session-id": "session-1",
      "mcp-protocol-version": "2025-06-18",
      "last-event-id": "7",
    }),
  );

  for (const name of [
    "host",
    "authorization",
    "connection",
    "content-length",
    "transfer-encoding",
    "keep-alive",
    "proxy-authorization",
    "accept-encoding",
    "expect",
  ]) {
    expect(out.has(name)).toBe(false);
  }
  expect(out.get("content-type")).toBe("application/json");
  expect(out.get("mcp-session-id")).toBe("session-1");
  expect(out.get("mcp-protocol-version")).toBe("2025-06-18");
  expect(out.get("last-event-id")).toBe("7");
});

test("response headers keep mcp headers and drop framing headers", () => {
  const out = filterResponseHeaders(
    new Headers({
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "mcp-session-id": "session-1",
      "mcp-protocol-version": "2025-06-18",
      "content-length": "268",
      connection: "keep-alive",
      "transfer-encoding": "chunked",
      "keep-alive": "timeout=5",
    }),
  );

  expect(out.get("content-type")).toBe("text/event-stream");
  expect(out.get("cache-control")).toBe("no-cache");
  expect(out.get("mcp-session-id")).toBe("session-1");
  expect(out.get("mcp-protocol-version")).toBe("2025-06-18");
  expect(out.has("content-length")).toBe(false);
  expect(out.has("connection")).toBe(false);
  expect(out.has("transfer-encoding")).toBe(false);
  expect(out.has("keep-alive")).toBe(false);
});

test("cors headers expose mcp session id", () => {
  expect(CORS_HEADERS["access-control-allow-origin"]).toBe("*");
  expect(CORS_HEADERS["access-control-expose-headers"]).toContain("mcp-session-id");
  expect(CORS_HEADERS["access-control-allow-headers"]).toContain("mcp-session-id");
});

import { afterEach, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { createProxyHandler } from "../src/proxy.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];

function startUpstream(handler: (req: Request) => Response | Promise<Response>) {
  const seen: Array<{ method: string; headers: Headers }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen.push({ method: req.method, headers: new Headers(req.headers) });
      return handler(req);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}/mcp`, seen };
}

function startProxy(env: Record<string, string> = {}) {
  const config = loadConfig({
    env: {
      HOST: "127.0.0.1",
      PORT: "3668",
      UPSTREAM_URL: "http://127.0.0.1:3667/mcp",
      LOG_DIR: "log",
      ...env,
    },
    args: [],
    envFile: null,
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createProxyHandler(config),
  });
  servers.push(server);
  return { base: `http://127.0.0.1:${server.port}`, config };
}

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

test("forwards initialize and returns upstream mcp-session-id", async () => {
  const upstream = startUpstream(
    () =>
      new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
        {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "mcp-session-id": "session-abc",
          },
        },
      ),
  );
  const proxy = startProxy({ UPSTREAM_URL: upstream.url });

  const res = await fetch(`${proxy.base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
  });

  expect(res.status).toBe(200);
  expect(res.headers.get("mcp-session-id")).toBe("session-abc");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(upstream.seen.length).toBe(1);
  expect(upstream.seen[0]!.method).toBe("POST");
});

test("forwards GET and DELETE to upstream", async () => {
  const upstream = startUpstream((req) =>
    new Response(req.method === "DELETE" ? null : "ok", {
      status: req.method === "DELETE" ? 204 : 200,
    }),
  );
  const proxy = startProxy({ UPSTREAM_URL: upstream.url });

  const getRes = await fetch(`${proxy.base}/mcp`, {
    headers: { accept: "text/event-stream" },
  });
  expect(getRes.status).toBe(200);

  const delRes = await fetch(`${proxy.base}/mcp`, { method: "DELETE" });
  expect(delRes.status).toBe(204);

  expect(upstream.seen.map((entry) => entry.method)).toEqual(["GET", "DELETE"]);
});

test("passes upstream error status and body through", async () => {
  const body = '{"jsonrpc":"2.0","error":{"code":-32000,"message":"bad"}}';
  const upstream = startUpstream(
    () =>
      new Response(body, {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
  );
  const proxy = startProxy({ UPSTREAM_URL: upstream.url });

  const res = await fetch(`${proxy.base}/mcp`, { method: "POST", body: "{}" });
  expect(res.status).toBe(400);
  expect(await res.text()).toBe(body);
});

test("health and OPTIONS are answered locally", async () => {
  const upstream = startUpstream(() => new Response("should not be called"));
  const proxy = startProxy({ UPSTREAM_URL: upstream.url });

  const health = await fetch(`${proxy.base}/health`);
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true, upstream: upstream.url });

  const options = await fetch(`${proxy.base}/mcp`, { method: "OPTIONS" });
  expect(options.status).toBe(204);
  expect(options.headers.get("access-control-allow-origin")).toBe("*");
  expect(upstream.seen.length).toBe(0);
});

test("requires bearer token when configured and never forwards it upstream", async () => {
  const upstream = startUpstream(
    () => new Response("ok", { headers: { "mcp-session-id": "s1" } }),
  );
  const proxy = startProxy({ UPSTREAM_URL: upstream.url, PROXY_TOKEN: "secret" });

  expect((await fetch(`${proxy.base}/mcp`)).status).toBe(401);
  expect(
    (await fetch(`${proxy.base}/mcp`, { headers: { authorization: "Bearer wrong" } }))
      .status,
  ).toBe(401);
  expect(upstream.seen.length).toBe(0);

  const ok = await fetch(`${proxy.base}/mcp`, {
    headers: { authorization: "Bearer secret" },
  });
  expect(ok.status).toBe(200);
  expect(upstream.seen.length).toBe(1);
  expect(upstream.seen[0]!.headers.has("authorization")).toBe(false);
});

test("returns 502 when upstream is unreachable", async () => {
  const proxy = startProxy({ UPSTREAM_URL: "http://127.0.0.1:1/mcp" });

  const res = await fetch(`${proxy.base}/mcp`, { method: "POST", body: "{}" });
  expect(res.status).toBe(502);
  const body = (await res.json()) as { error: string; upstream: string };
  expect(body.error).toBe("upstream unreachable");
  expect(body.upstream).toBe("http://127.0.0.1:1/mcp");
});

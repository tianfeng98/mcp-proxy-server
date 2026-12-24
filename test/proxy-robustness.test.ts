import { afterEach, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { createProxyHandler } from "../src/proxy.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function startUpstream(handler: (req: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/mcp`;
}

function startProxy(upstreamUrl: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createProxyHandler(
      loadConfig({
        env: {
          HOST: "127.0.0.1",
          PORT: "3668",
          UPSTREAM_URL: upstreamUrl,
          LOG_DIR: "log",
        },
        args: [],
        envFile: null,
      }),
    ),
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

test("streams SSE chunks without buffering", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const upstreamUrl = startUpstream(() => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode("event: message\ndata: first\n\n"));
        await gate;
        controller.enqueue(encoder.encode("event: message\ndata: second\n\n"));
        controller.close();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  });

  const base = startProxy(upstreamUrl);
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { accept: "text/event-stream" },
    body: "{}",
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();

  const first = await Promise.race([
    reader.read(),
    Bun.sleep(1000).then(() => {
      throw new Error("proxy buffered the SSE stream");
    }),
  ]);
  expect(decoder.decode(first.value)).toContain("data: first");
  expect(decoder.decode(first.value)).not.toContain("data: second");

  release();
  let rest = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    rest += decoder.decode(chunk.value, { stream: true });
  }
  expect(rest).toContain("data: second");
});

test("handles 204/205/304 without body", async () => {
  for (const status of [204, 205, 304]) {
    const upstreamUrl = startUpstream(() => new Response(null, { status }));
    const base = startProxy(upstreamUrl);
    const res = await fetch(`${base}/mcp`, { method: "DELETE" });
    expect(res.status).toBe(status);
    expect(await res.text()).toBe("");
  }
});

test("passes large request body through intact", async () => {
  const upstreamUrl = startUpstream(async (req) => {
    const text = await req.text();
    return Response.json({ length: text.length });
  });
  const base = startProxy(upstreamUrl);
  const payload = "a".repeat(2 * 1024 * 1024);

  const res = await fetch(`${base}/mcp`, { method: "POST", body: payload });
  expect(await res.json()).toEqual({ length: payload.length });
});

test("preserves UTF-8 payloads byte for byte", async () => {
  const payload = '{"text":"中文设计稿 ✨"}';
  const upstreamUrl = startUpstream(async (req) => {
    const text = await req.text();
    return new Response(text, {
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  });
  const base = startProxy(upstreamUrl);

  const res = await fetch(`${base}/mcp`, { method: "POST", body: payload });
  expect(await res.text()).toBe(payload);
});

test("keeps concurrent sessions isolated", async () => {
  const upstreamUrl = startUpstream(async (req) => {
    const session = req.headers.get("mcp-session-id") ?? "none";
    await Bun.sleep(session === "slow" ? 50 : 5);
    return new Response(session);
  });
  const base = startProxy(upstreamUrl);

  const [slow, fast] = await Promise.all([
    fetch(`${base}/mcp`, { headers: { "mcp-session-id": "slow" } }).then((r) =>
      r.text(),
    ),
    fetch(`${base}/mcp`, { headers: { "mcp-session-id": "fast" } }).then((r) =>
      r.text(),
    ),
  ]);

  expect(slow).toBe("slow");
  expect(fast).toBe("fast");
});

test("survives a client aborting an SSE stream", async () => {
  const upstreamUrl = startUpstream(() => {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("event: message\ndata: first\n\n"));
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode("event: message\ndata: ping\n\n"));
          } catch {
            if (timer) clearInterval(timer);
          }
        }, 20);
      },
      cancel() {
        if (timer) clearInterval(timer);
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const base = startProxy(upstreamUrl);

  const controller = new AbortController();
  const res = await fetch(`${base}/mcp`, {
    headers: { accept: "text/event-stream" },
    signal: controller.signal,
  });
  const reader = res.body!.getReader();
  await reader.read();
  controller.abort();
  await Bun.sleep(50);

  const health = await fetch(`${base}/health`);
  expect(health.status).toBe(200);
});

test("strips stale content-encoding after Bun decompresses", async () => {
  const plaintext = '{"ok":true,"text":"中文"}';
  const gzipped = Bun.gzipSync(new TextEncoder().encode(plaintext));
  const upstreamUrl = startUpstream(
    () =>
      new Response(gzipped, {
        headers: {
          "content-type": "application/json",
          "content-encoding": "gzip",
        },
      }),
  );
  const base = startProxy(upstreamUrl);

  const res = await fetch(`${base}/mcp`);
  expect(res.headers.get("content-encoding")).toBeNull();
  expect(await res.text()).toBe(plaintext);
});

test("aborts the upstream request when the client disconnects", async () => {
  let resolveAborted!: () => void;
  const aborted = new Promise<void>((resolve) => {
    resolveAborted = resolve;
  });
  let sawUpstreamAbort = false;

  const upstreamUrl = startUpstream((req) => {
    req.signal.addEventListener("abort", () => {
      sawUpstreamAbort = true;
      resolveAborted();
    });
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode("event: message\ndata: first\n\n"),
        );
      },
      cancel() {
        resolveAborted();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const base = startProxy(upstreamUrl);

  const controller = new AbortController();
  const res = await fetch(`${base}/mcp`, {
    headers: { accept: "text/event-stream" },
    signal: controller.signal,
  });
  const reader = res.body!.getReader();
  await reader.read();
  controller.abort();

  await Promise.race([
    aborted,
    Bun.sleep(1000).then(() => {
      throw new Error("upstream request was not aborted");
    }),
  ]);
  expect(sawUpstreamAbort).toBe(true);
});


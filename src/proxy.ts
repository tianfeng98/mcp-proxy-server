import { createHash, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";

/** 跨域响应头配置，允许浏览器客户端访问 MCP 相关请求头 */
export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400",
};

/** 转发到上游时需要剔除的请求头集合（逐跳头、鉴权头等） */
const REQUEST_HEADER_DENYLIST = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "upgrade",
  "te",
  "trailer",
  "authorization",
  "accept-encoding",
  "expect",
]);

/** 返回给客户端时需要剔除的响应头集合（逐跳头等） */
const RESPONSE_HEADER_DENYLIST = new Set([
  "connection",
  "content-length",
  // Bun 的 fetch 会自动解压 gzip/br 等响应体，但会保留该响应头，
  // 如果原样转发会导致客户端尝试解码已经是明文的响应体。
  "content-encoding",
  "transfer-encoding",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
]);

/** 计算字符串的 SHA-256 摘要，用于常量时间比较 Token */
const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * 校验请求是否通过鉴权
 * @param request 客户端请求
 * @param token 配置的鉴权 Token，未配置时直接放行
 */
export function isAuthorized(
  request: Request,
  token: string | undefined,
): boolean {
  // 未配置 Token 时不做鉴权
  if (!token) return true;

  // 读取 Authorization 请求头
  const header = request.headers.get("authorization");
  if (!header) return false;

  // 解析 Bearer Token（协议名大小写不敏感）
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const candidate = match?.[1]?.trim();
  if (!candidate) return false;

  // 使用常量时间比较，避免时序攻击
  return timingSafeEqual(sha256(candidate), sha256(token));
}

/** 按黑名单过滤请求头或响应头 */
function filterHeaders(headers: Headers, denylist: Set<string>): Headers {
  const out = new Headers();
  for (const [name, value] of headers) {
    // 头部名称大小写不敏感，统一转小写后判断
    if (!denylist.has(name.toLowerCase())) out.set(name, value);
  }
  return out;
}

/** 过滤需要转发给上游的请求头 */
export function filterRequestHeaders(headers: Headers): Headers {
  return filterHeaders(headers, REQUEST_HEADER_DENYLIST);
}

/** 过滤需要返回给客户端的响应头 */
export function filterResponseHeaders(headers: Headers): Headers {
  return filterHeaders(headers, RESPONSE_HEADER_DENYLIST);
}

/** 不允许携带响应体的状态码集合 */
const NO_BODY_STATUSES = new Set([204, 205, 304]);

/** 为响应头附加 CORS 头 */
function withCors(headers: Headers): Headers {
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    headers.set(name, value);
  }
  return headers;
}

/** 构造 JSON 响应（自动附加 CORS 头） */
function jsonResponse(body: unknown, status: number): Response {
  const headers = withCors(
    new Headers({ "content-type": "application/json; charset=utf-8" }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * 创建反向代理请求处理器
 * @param config 代理运行配置
 */
export function createProxyHandler(
  config: Config,
): (request: Request) => Promise<Response> {
  return async (request) => {
    // 1. 优先处理 CORS 预检请求
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: withCors(new Headers()) });
    }

    // 2. 本地健康检查接口
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return jsonResponse({ ok: true, upstream: config.upstreamUrl }, 200);
    }

    // 3. 校验鉴权
    if (!isAuthorized(request, config.token)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }

    // 4. 转发请求到上游 MCP 服务
    try {
      const init: RequestInit & { duplex?: "half" } = {
        method: request.method,
        headers: filterRequestHeaders(request.headers),
        redirect: "manual",
        // 传递客户端断开信号，避免长连接 SSE 连接在上游服务泄漏
        signal: request.signal,
      };

      // 非 GET/HEAD 且存在请求体时以流式方式透传请求体
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        request.body
      ) {
        init.body = request.body;
        init.duplex = "half";
      }

      // 发起上游请求并透传状态码、响应头与流式响应体
      const upstream = await fetch(config.upstreamUrl, init);
      const headers = withCors(filterResponseHeaders(upstream.headers));
      const body = NO_BODY_STATUSES.has(upstream.status) ? null : upstream.body;

      return new Response(body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch {
      // 上游不可达时返回 502
      return jsonResponse(
        { error: "upstream unreachable", upstream: config.upstreamUrl },
        502,
      );
    }
  };
}

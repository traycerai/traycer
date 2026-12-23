import { request as httpRequest } from "node:http";
import { Agent, request } from "node:https";
import { isIP, Socket } from "node:net";
import { versions } from "node:process";
import { connect } from "node:tls";
import type { ServerFetch } from "./server-fetch";

export interface ProxySettings {
  readonly httpProxy: string;
  readonly httpsProxy: string;
  readonly noProxy: string;
}

export function readProxySettings(
  env: Readonly<Partial<Record<string, string>>>,
): ProxySettings {
  return {
    httpProxy: env.http_proxy?.trim() || env.HTTP_PROXY?.trim() || "",
    httpsProxy: env.https_proxy?.trim() || env.HTTPS_PROXY?.trim() || "",
    noProxy: env.no_proxy?.trim() || env.NO_PROXY?.trim() || "",
  };
}

// The CLI can install a dispatcher from settings distinct from process.env.
let readActiveProxy: () => ProxySettings | null = () => {
  const { env } = process;
  if (env.NODE_USE_ENV_PROXY !== "1") return null;
  // Undici treats even an empty lowercase variable as an explicit setting.
  return {
    httpProxy: env.http_proxy ?? env.HTTP_PROXY ?? "",
    httpsProxy: env.https_proxy ?? env.HTTPS_PROXY ?? "",
    noProxy: env.no_proxy ?? env.NO_PROXY ?? "",
  };
};

export function setServerProxySource(source: () => ProxySettings | null): void {
  readActiveProxy = source;
}

// Match EnvHttpProxyAgent: a bare domain also excludes its subdomains, and
// whitespace separates entries. Node's HTTPS agent interprets both differently.
function bypassesProxy(url: URL, noProxy: string): boolean {
  if (noProxy === "*") return true;
  const port = Number(url.port) || 443;
  return noProxy.split(/[,\s]+/).some((entry) => {
    if (!entry) return false;
    const match = /^(.+):(\d+)$/.exec(entry);
    const restrictedPort = Number(match?.[2] ?? 0);
    if (restrictedPort !== 0 && restrictedPort !== port) return false;
    const host = (match?.[1] ?? entry).replace(/^\*?\./, "").toLowerCase();
    return url.hostname === host || url.hostname.endsWith(`.${host}`);
  });
}

// ClientRequest consumes its own signal before the agent opens a socket.
// Keep it available to cancel a CONNECT that has not answered yet.
const tunnelSignal = Symbol("tunnelSignal");

function proxyAgent(proxy: URL): Agent {
  const options = { keepAlive: true, timeout: 5000 };
  const [major, minor] = versions.node.split(".").map(Number);
  if (
    major > 24 ||
    (major === 24 && minor >= 5) ||
    (major === 22 && minor >= 21)
  ) {
    return new Agent({
      ...options,
      proxyEnv: { HTTPS_PROXY: proxy.href, NO_PROXY: "" },
    });
  }

  // Older npm CLI runtimes ignore proxyEnv and would silently dial direct.
  const agent = new Agent(options);
  const send = proxy.protocol === "https:" ? request : httpRequest;
  const proxyHost = proxy.hostname.replace(/^\[|\]$/g, "");
  const headers: Record<string, string> = {};
  if (proxy.username || proxy.password) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers["Proxy-Authorization"] =
      `Basic ${Buffer.from(credentials).toString("base64")}`;
  }
  agent.createConnection = (target, done) => {
    if (!done || !target.host) throw new Error("Missing tunnel destination");
    const host = target.host;
    const authority = `${isIP(host) === 6 ? `[${host}]` : host}:${target.port || 443}`;
    const signal = tunnelSignal in target ? target[tunnelSignal] : undefined;
    const tunnel = send({
      agent: false,
      hostname: proxyHost,
      port: proxy.port || undefined,
      servername: isIP(proxyHost) ? "" : proxyHost,
      method: "CONNECT",
      path: authority,
      headers: { ...headers, Host: authority },
      signal: signal instanceof AbortSignal ? signal : undefined,
    });
    tunnel.once("error", (error) => {
      // Node ignores the socket on failure, including aborts before assignment.
      done(error, (tunnel.socket ?? new Socket()).destroy());
    });
    tunnel.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200 || head.length !== 0) {
        done(new Error("HTTPS proxy refused CONNECT"), socket.destroy());
        return;
      }
      done(
        null,
        connect({ socket, host, servername: isIP(host) ? undefined : host }),
      );
    });
    tunnel.end();
    return undefined;
  };
  return agent;
}

let cached: { readonly proxy: string; readonly agent: Agent } | undefined;

function serverAgent(url: URL): Agent | null {
  const settings = readActiveProxy();
  const proxy = settings && (settings.httpsProxy || settings.httpProxy);
  if (cached && cached.proxy !== proxy) {
    cached.agent.destroy();
    cached = undefined;
  }
  if (!settings || !proxy || bypassesProxy(url, settings.noProxy)) return null;
  if (cached) return cached.agent;

  const parsed = new URL(proxy);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsupported HTTPS proxy");
  }
  cached = { proxy, agent: proxyAgent(parsed) };
  return cached.agent;
}

export const fetchServer: ServerFetch = async (url, init) => {
  if (!init.headers["Proxy-Authorization"]) return fetch(url, init);
  const target = new URL(url);
  const agent = target.protocol === "https:" ? serverAgent(target) : null;
  if (agent === null) return fetch(url, init);

  // IAP authenticates the origin request. Undici rejects this header there,
  // and its proxy token would go to CONNECT. Node's HTTPS agent keeps the
  // two requests separate without following redirects.
  return new Promise<Response>((resolve, reject) => {
    const options = {
      agent,
      method: init.method,
      headers: { ...init.headers, "Accept-Encoding": "identity" },
      signal: init.signal,
      [tunnelSignal]: init.signal,
    };
    const req = request(url, options, (res) => {
      const status = res.statusCode;
      if (status === undefined || status < 200 || status > 599) {
        res.destroy();
        reject(new Error("Invalid server response"));
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(name, item);
        } else if (value !== undefined) headers.set(name, value);
      }
      if (
        init.method === "HEAD" ||
        status === 204 ||
        status === 205 ||
        status === 304
      ) {
        res.resume();
        resolve(new Response(null, { status, headers }));
        return;
      }
      // Let the caller bound and cancel a failure body before it all arrives.
      const chunks = res[Symbol.asyncIterator]();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await chunks.next();
          if (chunk.done) controller.close();
          else controller.enqueue(chunk.value);
        },
        cancel() {
          res.destroy();
        },
      });
      resolve(new Response(body, { status, headers }));
    });
    req.on("error", reject);
    // Node does not infer framing for DELETE. Without a byte length the
    // origin can see an empty JSON request even when end() receives "{}".
    if (init.body) {
      req.setHeader("Content-Length", Buffer.byteLength(init.body));
    } else {
      req.removeHeader("Content-Type");
    }
    req.end(init.body);
  });
};

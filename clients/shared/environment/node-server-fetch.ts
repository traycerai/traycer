import { Agent, request } from "node:https";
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

let cached:
  | {
      readonly proxy: string;
      readonly noProxy: string;
      readonly agent: Agent;
    }
  | undefined;

function serverAgent(url: URL): Agent | null {
  const settings = readActiveProxy();
  if (!settings) return null;
  const proxy = settings.httpsProxy || settings.httpProxy;
  const { noProxy } = settings;
  if (!proxy || bypassesProxy(url, noProxy)) return null;
  if (cached?.proxy === proxy && cached.noProxy === noProxy)
    return cached.agent;

  // Node silently dials direct for an unsupported proxy scheme.
  if (!/^https?:\/\//.test(proxy)) throw new Error("Unsupported HTTPS proxy");
  const agent = new Agent({
    keepAlive: true,
    proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: "" },
  });
  cached = { proxy, noProxy, agent };
  return agent;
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
    const req = request(
      url,
      {
        agent,
        method: init.method,
        headers: init.headers,
        signal: init.signal,
      },
      (res) => {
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
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
};

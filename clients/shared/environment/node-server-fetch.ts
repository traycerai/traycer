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
let installedProxy: (() => ProxySettings | null) | undefined;
export function setServerProxySource(source: () => ProxySettings | null): void {
  installedProxy = source;
}

export const fetchServer: ServerFetch = async (url, init) => {
  if (
    !init.headers["Proxy-Authorization"] ||
    new URL(url).protocol !== "https:"
  ) {
    return fetch(url, init);
  }

  const settings = installedProxy?.() ?? readProxySettings(process.env);
  // Match EnvHttpProxyAgent's HTTPS fallback when only HTTP_PROXY is set.
  const proxy = settings.httpsProxy || settings.httpProxy;
  if (!proxy) return fetch(url, init);

  // Node silently dials direct for an unsupported proxy scheme.
  if (!/^https?:\/\//.test(proxy)) throw new Error("Unsupported HTTPS proxy");

  // IAP authenticates the origin request. Undici rejects this header there,
  // and its proxy token would go to CONNECT. Node's HTTPS agent keeps the
  // two requests separate and honors NO_PROXY without following redirects.
  const agent = new Agent({
    proxyEnv: { HTTPS_PROXY: proxy, NO_PROXY: settings.noProxy },
  });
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
        if (
          init.method === "HEAD" ||
          status === 204 ||
          status === 205 ||
          status === 304
        ) {
          res.resume();
          resolve(new Response(null, { status }));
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
        resolve(new Response(body, { status }));
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
};

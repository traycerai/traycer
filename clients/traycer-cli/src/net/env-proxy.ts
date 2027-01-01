import {
  Client,
  EnvHttpProxyAgent,
  Pool,
  buildConnector,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from "undici";

import {
  readProxySettings,
  setServerProxySource,
  type ProxySettings,
} from "@traycer-clients/shared/environment/node-server-fetch";

let installedProxy: EnvHttpProxyAgent | null = null;
let installedOptions: ProxySettings | null = null;

function currentProxySettings(): ProxySettings | null {
  return installedProxy !== null && getGlobalDispatcher() === installedProxy
    ? installedOptions
    : null;
}

/**
 * ProxyAgent names the proxy in its TLS handshake even when the address is an
 * IP, which Node 26 refuses. Left without a name, the connector takes it from
 * the host and omits an IP.
 */
function proxyConnector(
  connect: buildConnector.connector,
): buildConnector.connector {
  return (options, callback) =>
    connect({ ...options, servername: undefined }, callback);
}

/** Give each CLI WebSocket its own cancellable proxy tunnel. */
export function createWebSocketProxyDispatcher(
  connect: buildConnector.connector,
): EnvHttpProxyAgent | null {
  const settings = currentProxySettings();
  if (settings === null) return null;
  return new EnvHttpProxyAgent({
    ...settings,
    connect,
    clientFactory: (origin) =>
      new Client(origin, { connect: proxyConnector(connect) }),
  });
}

/**
 * Route the CLI's outbound HTTP through the machine's configured proxy.
 *
 * Node's built-in `fetch` ignores `HTTP_PROXY`/`HTTPS_PROXY` unless the process
 * was STARTED with `NODE_USE_ENV_PROXY=1` - the option is read during bootstrap,
 * so setting the variable from inside the process is too late (measured on Node
 * 24: an in-process assignment still resolved the origin directly). The CLI
 * ships as a single executable, so there is no launcher to pass that flag from;
 * installing undici's `EnvHttpProxyAgent` as the global dispatcher is what makes
 * the same environment variables work.
 *
 * `EnvHttpProxyAgent` implements the semantics of those variables - notably the
 * per-host `NO_PROXY` exclusion list - but it reads them from `process.env`
 * unless each one is passed explicitly. Passing them keeps the injected `env`
 * the single source of truth, so the test seam exercises the same values the
 * agent will actually route on rather than whatever the runner happens to
 * export.
 */
const PROXY_ENV_VARS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
] as const;

/**
 * Installs the env-driven proxy dispatcher when the environment asks for one.
 *
 * Returns the variable that triggered it, or `null` when no proxy is
 * configured - in which case the default dispatcher is deliberately left
 * untouched, so the overwhelmingly common no-proxy path keeps Node's own
 * connection pooling and defaults rather than an equivalent-but-different agent.
 */
export function installEnvProxyDispatcher(
  env: Readonly<Partial<Record<string, string>>>,
): string | null {
  const configured = PROXY_ENV_VARS.find(
    (name) => (env[name] ?? "").trim().length > 0,
  );
  if (configured === undefined) return null;
  installedOptions = readProxySettings(env);
  installedProxy = new EnvHttpProxyAgent({
    ...installedOptions,
    clientFactory: (origin) =>
      new Pool(origin, { connect: proxyConnector(buildConnector({})) }),
  });
  setGlobalDispatcher(installedProxy);
  setServerProxySource(currentProxySettings);
  return configured;
}

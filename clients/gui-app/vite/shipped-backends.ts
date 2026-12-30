/** Mirrors the desktop's baked value (`clients/desktop/src/config.ts`). */
export const RELAY_BASE_URL = "wss://relay.traycer.ai/attach";

/**
 * Deployed backend sets for the shells that ship a baked bundle: the phone
 * (`TRAYCER_MOBILE_ENV`) and the website (`TRAYCER_WEB_ENV`). The values mirror
 * the desktop's `config.ts` and the host's `set-deploy-target` targets - these
 * endpoints move together. A shipped bundle bakes its environment as a literal,
 * so a stray env var cannot repoint it; only a dev config reads `TRAYCER_DEV_*`
 * overrides (`dev-stack.ts`).
 *
 * `poolBaseUrl` is the server pool's session endpoint, the staging release
 * target's `cloud.poolUrl`. Staging only: production has no pool, and its
 * empty value keeps a production build on today's routing and screens.
 */
export const SHIPPED_BACKENDS = {
  staging: {
    authnBaseUrl: "https://authn.dev.traycer.ai",
    // The host's staging `traycerServerBaseUrl`. Fronted by IAP: a call that
    // carries only the user bearer is refused there.
    serverBaseUrl: "https://server.dev.traycer.ai",
    cloudUiBaseUrl: "https://dev.traycer.ai",
    relayBaseUrl: "wss://relay.dev.traycer.ai/attach",
    poolBaseUrl: "wss://pool.sandbox.dev.traycer.ai/v1/session",
  },
  production: {
    authnBaseUrl: "https://authn.traycer.ai",
    serverBaseUrl: "https://server.traycer.ai",
    cloudUiBaseUrl: "https://traycer.ai",
    relayBaseUrl: RELAY_BASE_URL,
    poolBaseUrl: "",
  },
} as const;

export type ShippedEnvironment = keyof typeof SHIPPED_BACKENDS;

import {
  parseAddToBotLink,
  type AddToBotLink,
} from "@traycer-clients/shared/platform/add-to-bot-link";
import {
  parseChatLink,
  type ChatLink,
} from "@traycer-clients/shared/platform/chat-link";
import {
  parseConnectorLink,
  type ConnectorLink,
} from "@traycer-clients/shared/platform/connector-link";
import {
  parseConnectorReturn,
  type ConnectorReturnDelivery,
} from "@traycer-clients/shared/platform/connector-return";
import {
  parseWebhookConnectorLink,
  type WebhookConnectorLink,
} from "@traycer/protocol/environment/connector-app-link";
import { app } from "electron";
import { config, DESKTOP_PROTOCOL_SCHEME } from "../../config";
import { log } from "../app/logger";
import {
  devDesktopSlotForEnvironment,
  devDesktopSlotProtocolScheme,
} from "../host/dev-desktop-slot";

// Environment-specific so a dev build doesn't share `traycer://` with an
// installed staging/prod app (see `DESKTOP_PROTOCOL_SCHEME`), and
// slot-specific under multi-run dev so concurrent `make dev-desktop` runs
// don't steal each other's auth-callback deep links (the OS routes a scheme
// to exactly one app - last registration wins). Module-scope is safe:
// `DEV_DESKTOP_SLOT` is fixed for the lifetime of a real process (same
// contract as `cli-discovery.ts`). The renderer derives the matching
// redirect URI in `renderer-shell/sign-in-url.ts`; the two MUST agree or the
// cloud's redirect lands on a scheme nobody registered.
const PROTOCOL_SCHEME = devDesktopSlotProtocolScheme(
  DESKTOP_PROTOCOL_SCHEME,
  devDesktopSlotForEnvironment(config.environment, process.env),
);
const AUTH_CALLBACK_PATH = "auth/callback";

/**
 * Fired when the user returns from the device-approval browser tab via a
 * `traycer://auth/callback` deep link. It is a pure, payload-free signal: the
 * handler focuses the window and nudges the in-flight device poll (see
 * `runner-ipc-bridge.deliverAuthReturnSignal`). It parses no query string and
 * drives no token exchange - device flow is the only login, and the token
 * always arrives over the `/device/token` poll, so the deep link is just an
 * optimization. Login still completes poll-only if it never fires.
 */
export type AuthReturnSignalHandler = () => void;

/** A link that opens a place in the app. */
export type AppLink = ChatLink | AddToBotLink;

/**
 * Whether `uri` is a `traycer://auth/callback` deep link (ignoring any query).
 * A stray legacy `?code=…` is tolerated - we never read it. Other traycer
 * deep links (e.g. session links) and non-traycer URIs return `false`.
 */
function isAuthCallbackUri(uri: string): boolean {
  if (!uri.startsWith(`${PROTOCOL_SCHEME}://`)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  const path = `${parsed.host}${parsed.pathname}`
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  return path === AUTH_CALLBACK_PATH;
}

/** The deployment stamp and OS registration must both name this app. */
export function connectorReturnScheme(): string | null {
  if (!app.isPackaged || process.defaultApp) return null;
  switch (config.environment) {
    case "production":
      if (PROTOCOL_SCHEME !== "traycer") return null;
      break;
    case "staging":
      if (PROTOCOL_SCHEME !== "traycer-staging") return null;
      break;
    case "dev":
      if (DESKTOP_PROTOCOL_SCHEME !== "traycer-dev") return null;
      break;
    default:
      return null;
  }
  try {
    return app.isDefaultProtocolClient(PROTOCOL_SCHEME)
      ? PROTOCOL_SCHEME
      : null;
  } catch {
    return null;
  }
}

/**
 * Registers the `traycer://` custom protocol and wires the platform-specific
 * entry points:
 *   - `app.setAsDefaultProtocolClient` is the cross-platform registration
 *     call. On macOS this is enough because OS deep links arrive via
 *     `open-url`. On Windows/Linux, Electron delivers the URL as an extra
 *     `argv` string to the secondary instance, so we also need
 *     `second-instance` with `app.requestSingleInstanceLock()`.
 *   - Early CLI argv scan catches links delivered on cold start before any
 *     window exists.
 *
 * The protocol registration is unchanged from the redirect era; only the
 * handler is demoted. A `traycer://auth/callback` deep link fires the
 * payload-free `AuthReturnSignalHandler` (focus + poll-nudge); it parses no
 * payload and drives no exchange. Connector returns, links that open a
 * connector, links to a place in the app and the address that opens Settings
 * at Webhook each use a separate handler. The last is told whether it arrived
 * while the app runs (`live`) or is among the arguments it started with.
 */
export function registerDeepLinkHandling(
  handler: AuthReturnSignalHandler,
  onConnectorReturn: (delivery: ConnectorReturnDelivery) => void,
  onConnectorLink: (link: ConnectorLink) => void,
  onAppLink: (link: AppLink) => void,
  onWebhookLink: (link: WebhookConnectorLink, live: boolean) => void,
): void {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [
        process.argv[1],
      ]);
    }
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
  }

  const deliver = (uri: string, live: boolean): void => {
    if (isAuthCallbackUri(uri)) {
      log.info("[deep-link] auth return signal - nudging the device poll");
      handler();
      return;
    }
    const link =
      parseChatLink(uri, PROTOCOL_SCHEME) ??
      parseAddToBotLink(uri, PROTOCOL_SCHEME);
    if (link !== null) {
      onAppLink(link);
      return;
    }
    const webhookLink = parseWebhookConnectorLink(uri, PROTOCOL_SCHEME);
    if (webhookLink !== null) {
      onWebhookLink(webhookLink, live);
      return;
    }
    const delivery = parseConnectorReturn(uri, connectorReturnScheme());
    if (delivery !== null) {
      onConnectorReturn(delivery);
      return;
    }
    const connectorLink = parseConnectorLink(uri, PROTOCOL_SCHEME);
    if (connectorLink !== null) onConnectorLink(connectorLink);
  };

  app.on("open-url", (event, url) => {
    event.preventDefault();
    deliver(url, true);
  });

  app.on("second-instance", (_event, argv) => {
    for (const uri of argv) {
      if (isTraycerUrl(uri)) deliver(uri, true);
    }
  });

  const initial = process.argv.filter(isTraycerUrl);
  if (initial.length > 0) {
    void app
      .whenReady()
      .then(() => initial.forEach((uri) => deliver(uri, false)));
  }
}

function isTraycerUrl(value: string): boolean {
  return value.startsWith(`${PROTOCOL_SCHEME}://`);
}

export { PROTOCOL_SCHEME };

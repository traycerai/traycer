import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { fetchServer } from "#server-fetch";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";

export type DeskPresenceSeverity = HostNotificationSeverity;

export type DeskPresenceReport = {
  readonly sessionId: string;
  readonly seq: number;
  readonly alertSeverities: readonly DeskPresenceSeverity[];
} & (
  | { readonly state: "here"; readonly idleMs: number }
  | { readonly state: "away" }
);

export type DeskPresenceReportResult = "ok" | "unavailable" | "failed";

const DESK_PRESENCE_FETCH_TIMEOUT_MS = 10_000;

/** Direct user-bearer call to the notification feed. A 404 means the server predates the route. */
export async function postDeskPresenceViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  report: DeskPresenceReport,
): Promise<DeskPresenceReportResult> {
  const abort = composeRequestAbort(null, DESK_PRESENCE_FETCH_TIMEOUT_MS);
  try {
    const url = new URL(
      "api/notification-feed/desk-presence",
      serverBaseUrl.endsWith("/") ? serverBaseUrl : `${serverBaseUrl}/`,
    );
    const response = await untilAborted(
      fetchServer(url.toString(), {
        method: "POST",
        headers: {
          ...(proxyToken === null
            ? {}
            : { "Proxy-Authorization": `Bearer ${proxyToken}` }),
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(report),
        signal: abort.signal,
        redirect: "manual",
      }),
      abort.signal,
    );
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 204) return "ok";
    if (response.status === 404) return "unavailable";
    return "failed";
  } catch {
    return "failed";
  } finally {
    abort.clear();
  }
}

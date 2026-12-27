import { useLayoutEffect, useRef } from "react";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import {
  connectorKey,
  type DiscordTrip,
  returnActions,
  returnView,
  type ReturnEnd,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  useRenderedConnectorServicesRead,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";

const CATALOGUE_ID = "discord";

/** `attempt_failed` leaves an attempt that says why; `failed` never got that far. */
export type DiscordPageEnd = ReturnEnd | "failed" | "attempt_failed";

export interface DiscordPageStart {
  /** The server to install in again. Null: the person picks one there. */
  readonly server: Pick<DiscordServer, "install" | "state"> | null;
  /** Null: a server is connected without a bot. */
  readonly trip: DiscordTrip | null;
  /**
   * Told how it ended, also after the surface that opened the page has closed.
   * A refused attempt can be tried again, so `attempt_failed` isn't the last.
   */
  readonly onEnd: (end: DiscordPageEnd) => void;
}

export interface DiscordPage {
  /** The trip to Discord's page that is open in the environment. */
  readonly attempt: ReturnView | null;
  readonly open: (page: DiscordPageStart) => Promise<void>;
}

/** One trip is open per environment: the last press has it. */
async function endOpenTrip(key: string): Promise<boolean> {
  const open = returnView(key);
  if (open === null || open.state.kind === "failed") return true;
  return returnActions(open).cancelAndWait();
}

/**
 * Discord's own page, where a person picks the server a bot goes to.
 * `services` is what the surface has read of the environment. Reading it here
 * would ask again for a read that failed, under a page that waits for it.
 */
export function useDiscordPage(
  environmentId: string | null,
  services: ConnectorServicesResult,
): DiscordPage {
  const read = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (service) => service.catalogueId === CATALOGUE_ID,
  );
  const latest = useRef({ environmentId, read, row });
  useLayoutEffect(() => {
    latest.current = { environmentId, read, row };
  });

  const open = async (page: DiscordPageStart): Promise<void> => {
    const heard = { told: false, over: false };
    const tell = (end: DiscordPageEnd): void => {
      if (heard.over) return;
      heard.told = true;
      // A retry keeps these callbacks, and may connect after a refusal.
      heard.over = end !== "attempt_failed";
      page.onEnd(end);
    };
    const environment = latest.current.environmentId;
    if (environment === null) {
      tell("failed");
      return;
    }
    const key = connectorKey(environment, CATALOGUE_ID, null);
    const free = await endOpenTrip(key);
    const { environmentId: now, read: pressed, row: discord } = latest.current;
    // What was read is now another environment's if it changed meanwhile.
    if (
      !free ||
      now !== environment ||
      pressed === null ||
      discord === undefined
    ) {
      tell("failed");
      return;
    }
    // People close the editor while they are at Discord. The bot is still
    // added after that, so the sign-in alone bounds the trip.
    const lifetime = (): boolean =>
      pressed.cloud.onOriginSignIn() &&
      pressed.auth.currentAuthEra().identity === pressed.viewerId;
    await connectFromSettings({
      environmentId: environment,
      cloud: pressed.cloud,
      read: pressed,
      name: "Discord",
      target: {
        kind: "service",
        row: discord,
        // Another server may be connected already.
        reconnect: true,
        discord: {
          server: page.server,
          trip: page.trip,
        },
      },
      current: () => pressed.accessCurrent() && lifetime(),
      lifetime,
      refused: (_code, _serverId, attempt) =>
        tell(attempt === null ? "failed" : "attempt_failed"),
      ended: tell,
      needsBots: true,
    });
    if (!heard.told && returnView(key) === null) tell("failed");
  };
  return {
    attempt: useConnectorReturn(environmentId, CATALOGUE_ID, null),
    open,
  };
}

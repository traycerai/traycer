import { useLayoutEffect, useRef } from "react";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import {
  connectorKey,
  returnActions,
  returnView,
  type ReturnEnd,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  useConnectorServices,
  useRenderedConnectorServicesRead,
} from "@/hooks/environment/use-connector-services";

const CATALOGUE_ID = "discord";
/** The sign-in service refuses a longer one, and a bot's own may be. */
const PAGE_NAME_LIMIT = 256;

/** `attempt_failed` leaves an attempt that says why; `failed` never got that far. */
export type DiscordPageEnd = ReturnEnd | "failed" | "attempt_failed";

export interface DiscordPageTrip {
  /** The server to install in again. Null: the person picks one there. */
  readonly install: DiscordServer["install"] | null;
  /** The row that the page completes, and the name it shows. Null: no bot. */
  readonly waiting: { readonly rowId: string; readonly botName: string } | null;
  /** Told once, also after the surface that opened the page has closed. */
  readonly onEnd: (end: DiscordPageEnd) => void;
}

export interface DiscordPage {
  /** The trip to Discord's page that is open in the environment. */
  readonly attempt: ReturnView | null;
  readonly open: (trip: DiscordPageTrip) => Promise<void>;
}

function nameForPage(name: string): string {
  // Half of a character of two units is no character.
  return name.slice(0, PAGE_NAME_LIMIT).replace(/[\uD800-\uDBFF]$/, "");
}

/** One trip is open per environment: the last press has it. */
async function endOpenTrip(key: string): Promise<boolean> {
  const open = returnView(key);
  if (open === null || open.state.kind === "failed") return true;
  return returnActions(open).cancelAndWait();
}

/** Discord's own page, where a person picks the server a bot goes to. */
export function useDiscordPage(environmentId: string | null): DiscordPage {
  const services = useConnectorServices(environmentId);
  const read = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (service) => service.catalogueId === CATALOGUE_ID,
  );
  const latest = useRef({ environmentId, read, row });
  useLayoutEffect(() => {
    latest.current = { environmentId, read, row };
  });

  const open = async (trip: DiscordPageTrip): Promise<void> => {
    let told = false;
    const tell = (end: DiscordPageEnd): void => {
      if (told) return;
      told = true;
      trip.onEnd(end);
    };
    const environment = latest.current.environmentId;
    if (environment === null) {
      tell("failed");
      return;
    }
    const key = connectorKey(environment, CATALOGUE_ID, null);
    const free = await endOpenTrip(key);
    const { read: pressed, row: discord } = latest.current;
    if (!free || pressed === null || discord === undefined) {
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
          install: trip.install,
          bot:
            trip.waiting === null
              ? null
              : {
                  waitingId: trip.waiting.rowId,
                  botName: nameForPage(trip.waiting.botName),
                },
        },
      },
      current: () => pressed.accessCurrent() && lifetime(),
      lifetime,
      refused: (_code, _serverId, attempt) =>
        tell(attempt === null ? "failed" : "attempt_failed"),
      ended: tell,
    });
    if (returnView(key) === null) tell("failed");
  };
  return {
    attempt: useConnectorReturn(environmentId, CATALOGUE_ID, null),
    open,
  };
}

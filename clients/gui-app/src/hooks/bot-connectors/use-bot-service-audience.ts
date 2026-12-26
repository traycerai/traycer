import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  ConnectorBotAudienceResponse,
  ConnectorBotWhoCanMessage,
  ConnectorServiceAudience,
  ConnectorServiceAudienceQuery,
  ConnectorServiceAudienceResponse,
} from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

type Provider = ConnectorServiceAudienceQuery["provider"];

/**
 * Who may message a bot in one service (`kind: "service"`). An older server
 * holds one choice for the whole bot instead (`kind: "bot"`), which every
 * service then shows and saves.
 */
export type BotAudience =
  | {
      readonly kind: "service";
      readonly choice: ConnectorServiceAudience;
      readonly updatedAt: string | null;
    }
  | {
      readonly kind: "bot";
      readonly choice: ConnectorBotWhoCanMessage;
      /** Whether that server takes "anyone", which it does for a team's bot. */
      readonly takesAnyone: boolean;
      readonly updatedAt: string | null;
    };

/** The choice a press saves, and what it replaces. */
interface AudiencePick {
  readonly choice: BotAudience["choice"];
  readonly shown: BotAudience;
}

function isFailure(
  error: unknown,
  kind: BotConnectorSettingsError["failure"]["kind"],
): boolean {
  return (
    error instanceof BotConnectorSettingsError && error.failure.kind === kind
  );
}

function ofService(audience: ConnectorServiceAudienceResponse): BotAudience {
  return {
    kind: "service",
    choice: audience.audience,
    updatedAt: audience.updatedAt,
  };
}

function ofBot(audience: ConnectorBotAudienceResponse): BotAudience {
  return {
    kind: "bot",
    choice: audience.whoCanMessage ?? audience.audience,
    takesAnyone: audience.whoCanMessage !== undefined,
    updatedAt: audience.updatedAt,
  };
}

async function readAudience(
  viewer: BotConnectorViewer,
  bot: ConnectorBotKey,
  provider: Provider,
): Promise<BotAudience> {
  try {
    const { audience } = await sendBotConnectorRead(viewer, {
      op: "service-audience.get",
      query: { ...bot, provider },
    });
    return ofService(audience);
  } catch (error: unknown) {
    // Telegram's choice is its own: it is never shown or saved as the bot's.
    if (provider === "telegram" || !isFailure(error, "unsupported"))
      throw error;
    const { audience } = await sendBotConnectorRead(viewer, {
      op: "audience.get",
      bot,
    });
    return ofBot(audience);
  }
}

/** `GET /api/connector-bindings/audience`: who may message the bot in `provider`. */
export function useBotServiceAudienceQuery(
  bot: ConnectorBotKey,
  provider: Provider,
): UseQueryResult<BotAudience> {
  const viewer = useBotConnectorViewer();
  return useQuery(
    queryOptions<BotAudience>({
      queryKey: botConnectorQueryKeys.audience(viewer, bot, provider),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () => readAudience(viewer, bot, provider),
      enabled: viewer.ready,
      retry: retryBotConnectorRead,
    }),
  );
}

interface PressedAudience {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly provider: Provider;
}

async function sendAudience(
  { viewer, bot, provider }: PressedAudience,
  { choice, shown }: AudiencePick,
  updatedAt: string | null,
): Promise<BotAudience> {
  if (shown.kind === "service") {
    if (choice !== "anyone" && choice !== "approved")
      throw new Error("Not a service's choice");
    const { audience } = await sendBotConnectorRead(viewer, {
      op: "service-audience.update",
      write: { ...bot, provider, audience: choice, updatedAt },
    });
    return ofService(audience);
  }
  if (choice === "approved") throw new Error("Not a whole bot's choice");
  const { audience } = await sendBotConnectorRead(viewer, {
    op: "audience.update",
    write: { ...bot, audience: choice, updatedAt },
  });
  return ofBot(audience);
}

/**
 * `PUT /api/connector-bindings/audience`. An older server keeps the bot's
 * picture under the same version, so a picture saved since the read refuses
 * the choice: it is sent once more while nobody else changed the choice.
 */
async function saveAudience(
  pick: AudiencePick,
  pressed: PressedAudience,
): Promise<BotAudience> {
  const { queryClient, viewer, bot, provider } = pressed;
  try {
    let saved: BotAudience;
    try {
      saved = await sendAudience(pressed, pick, pick.shown.updatedAt);
    } catch (error: unknown) {
      if (!isFailure(error, "stale")) throw error;
      const now = await readAudience(viewer, bot, provider);
      if (now.kind !== pick.shown.kind || now.choice !== pick.shown.choice)
        throw error;
      saved = await sendAudience(pressed, pick, now.updatedAt);
    }
    queryClient.setQueryData<BotAudience>(
      botConnectorQueryKeys.audience(viewer, bot, provider),
      saved,
    );
    return saved;
  } finally {
    // The other services show an older server's one choice, and a save that
    // was refused or lost its answer may have left another choice stored.
    void refreshBotConnectorReads(queryClient, {
      queryKey: botConnectorQueryKeys.audiences(viewer, bot),
    });
  }
}

export function useBotServiceAudienceSave(
  bot: ConnectorBotKey,
  provider: Provider,
): UseMutationResult<BotAudience, Error, AudiencePick> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    BotAudience,
    Error,
    AudiencePick,
    PressedAudience
  >(() => ({ queryClient, viewer, bot, provider }), {
    mutationKey: botConnectorMutationKeys.saveAudience(viewer, bot, provider),
    mutationFn: saveAudience,
  });
}

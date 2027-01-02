import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { ArrowUpRight, CircleAlert, X } from "lucide-react";
import {
  providerIdSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import { AsksAccessContext } from "@/components/chat/asks-access-context";
import { ChatViewerContext } from "@/components/chat/chat-status-capabilities";
import {
  useChatTileSession,
  type ChatTileSessionValue,
} from "@/components/chat/chat-tile-session-context";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import type {
  ServiceRowBot,
  ServiceRowView,
} from "@/components/chat/service-rows/service-row-view";
import { ServiceRowFor } from "@/components/chat/service-rows/service-rows";
import { useServiceRowBot } from "@/components/chat/service-rows/use-service-row-bot";
import {
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import { ServiceRowButton } from "@/components/task-bots/bot-channels/service-row";
import { chatRow } from "@/components/task-bots/chat-rows";
import { CreditRemedy } from "@/components/buying/credit-remedy";
import { Button } from "@/components/ui/button";
import { useChatBillingUrl } from "@/hooks/auth/use-chat-billing-url";
import { useOpenBillingPage } from "@/hooks/buying/use-buying-offer";
import { useTaskSandboxHost } from "@/hooks/epic/use-task-sandbox-end";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { openActiveModelPickerForHarness } from "@/lib/commands/active-model-picker-registry";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
import { cn } from "@/lib/utils";
import {
  needsYouItemChatId,
  signInRanOut,
  useFiledNeedsYouItems,
} from "@/stores/notifications/needs-you-items";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  useBotServiceNeedsStore,
  type BotServiceNeed,
} from "@/stores/task-bots/bot-service-needs-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

interface ServiceStop {
  /** This occurrence of the cause: one that comes back later is drawn again. */
  readonly key: string;
  readonly payload: HostNotificationBotServicePayload;
}

/**
 * What keeps the bot of this chat from answering in a chat service, or from
 * hearing from a service, under its last message: one line for each cause,
 * with the way out of it.
 */
export function BotServiceLines(): ReactNode {
  const session = useChatTileSession();
  const address = session?.address ?? null;
  const chatId =
    typeof address === "string" ? address : (address?.chatId ?? null);
  if (session === null || chatId === null) return null;
  return (
    <BotChatServiceLines
      key={`${session.epicId}\0${chatId}`}
      chat={session}
      chatId={chatId}
    />
  );
}

function BotChatServiceLines(props: {
  readonly chat: ChatTileSessionValue;
  readonly chatId: string;
}): ReactNode {
  const { chat, chatId } = props;
  const { epicId } = chat;
  const scope = useMemo(() => ({ epicId }), [epicId]);
  const items = useFiledNeedsYouItems(scope);
  const [dismissedStops, setDismissedStops] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const readingWidth = useReadingWidthStyle();
  const stops = items.flatMap((item): ServiceStop[] => {
    const payload = item.row.botService ?? null;
    if (payload === null || needsYouItemChatId(item) !== chatId) return [];
    // The bot's own message says it, to everyone who reads the chat.
    if (payload.cause === "access_ended") return [];
    const key = `${item.row.feedId}@${String(item.createdAt)}`;
    return dismissedStops.has(key) ? [] : [{ key, payload }];
  });
  const serviceNeeds = useChatServiceNeeds(epicId, chatId);
  const rowBot = useServiceRowBot();
  // A line for a service offers what the reader's role allows, and that is not
  // confirmed yet.
  const bot = useContext(AsksAccessContext) ? null : rowBot;
  const dismissStop = (key: string): void => {
    setDismissedStops((prior) => new Set([...prior, key]));
  };
  if (stops.length === 0 && (bot === null || serviceNeeds.kept.length === 0))
    return null;
  return (
    <div
      // On touch the buttons get finger-sized hit areas, and the lines stand
      // far enough apart for them.
      data-mobile-shell-touch-scope=""
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col items-start gap-1 pb-2 empty:hidden pointer-coarse:gap-5",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {stops.map(({ key, payload }) => (
        <ServiceLine
          key={key}
          label="Dismiss"
          disabled={false}
          onDismiss={() => dismissStop(key)}
        >
          <ServiceStopLine payload={payload} chat={chat} />
        </ServiceLine>
      ))}
      {bot === null || serviceNeeds.kept.length === 0 ? null : (
        <KeptServiceLines
          epicId={epicId}
          bot={bot}
          kept={serviceNeeds.kept}
          needed={serviceNeeds.needed}
          onDismissNeed={serviceNeeds.dismissProvider}
          onSettled={serviceNeeds.dropProvider}
        />
      )}
    </div>
  );
}

function needKey(need: Pick<BotServiceNeed, "provider" | "reason">): string {
  return `${need.provider}\0${need.reason}`;
}

/**
 * The services that keep this chat's bot out, and any dismissal of a present
 * need. A service stays while the way out begun on its line runs, then drops
 * once its need is gone and its row has returned to silent after being shown.
 */
function useChatServiceNeeds(epicId: string, chatId: string) {
  const taskNeeds = useBotServiceNeedsStore(({ byTask }) => byTask.get(epicId));
  const chatNeeds = useMemo(
    () => (taskNeeds ?? []).filter((need) => need.chatId === chatId),
    [taskNeeds, chatId],
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [kept, setKept] = useState<ReadonlyArray<string>>([]);

  const liveKeys = useMemo(() => new Set(chatNeeds.map(needKey)), [chatNeeds]);
  let activeDismissed = dismissed;
  if ([...dismissed].some((key) => !liveKeys.has(key))) {
    activeDismissed = new Set(
      [...dismissed].filter((key) => liveKeys.has(key)),
    );
    setDismissed(activeDismissed);
  }

  const needed = useMemo(
    () =>
      new Set(
        chatNeeds
          .filter((need) => !activeDismissed.has(needKey(need)))
          .map((need) => need.provider),
      ),
    [chatNeeds, activeDismissed],
  );

  const fresh = [...needed].filter((provider) => !kept.includes(provider));
  let shownKept = kept;
  if (fresh.length > 0) {
    shownKept = [...kept, ...fresh];
    setKept(shownKept);
  }

  const dismissProvider = (provider: string): void => {
    const keys = chatNeeds
      .filter((need) => need.provider === provider)
      .map(needKey);
    if (keys.length > 0) {
      setDismissed((prior) => new Set([...prior, ...keys]));
    }
    setKept((prior) => prior.filter((entry) => entry !== provider));
  };
  const dropProvider = useCallback((provider: string): void => {
    setKept((prior) =>
      prior.includes(provider)
        ? prior.filter((entry) => entry !== provider)
        : prior,
    );
  }, []);

  return { kept: shownKept, needed, dismissProvider, dropProvider };
}

function useBotServiceLineAccess(epicId: string, bot: ServiceRowBot) {
  const role = useEpicPermissionRole();
  const viewer = useContext(ChatViewerContext);
  const chat = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, bot.key.botChatId),
    null,
  );
  const host = useTaskSandboxHost(epicId, bot.hostId);
  const canEdit =
    isEditableRole(role) &&
    chat !== null &&
    chat.ownedByViewer &&
    !chat.pendingMove &&
    chat.archivedAt === null &&
    !viewer;
  const sandboxEnded = chat?.ownedByViewer === true && host.kind === "ended";
  return { canEdit, locked: sandboxEnded };
}

function KeptServiceLines(props: {
  readonly epicId: string;
  readonly bot: ServiceRowBot;
  readonly kept: ReadonlyArray<string>;
  readonly needed: ReadonlySet<string>;
  readonly onDismissNeed: (provider: string) => void;
  readonly onSettled: (provider: string) => void;
}): ReactNode {
  const { bot, epicId, kept, needed, onDismissNeed, onSettled } = props;
  const { canEdit, locked } = useBotServiceLineAccess(epicId, bot);
  return kept.map((provider) => (
    <ServiceRowFor
      key={provider}
      catalogueId={provider}
      bot={bot}
      canEdit={canEdit}
      locked={locked}
      look="line"
      server={null}
    >
      {({ standing, leave, below, readOnly }) =>
        readOnly ? (
          standing
        ) : (
          <>
            <KeptServiceLineBody
              provider={provider}
              standing={standing}
              leave={leave}
              locked={locked}
              needed={needed.has(provider)}
              onDismissNeed={onDismissNeed}
              onSettled={onSettled}
            />
            {below === undefined || below === null ? null : (
              <div className="max-w-full pl-6">{below}</div>
            )}
          </>
        )
      }
    </ServiceRowFor>
  ));
}

function KeptServiceLineBody(props: {
  readonly provider: string;
  readonly standing: ReactNode;
  readonly leave: ServiceRowView["leave"];
  /** Holds Cancel. A Dismiss stays live: it only clears what is left over. */
  readonly locked: boolean;
  readonly needed: boolean;
  readonly onDismissNeed: (provider: string) => void;
  readonly onSettled: (provider: string) => void;
}): ReactNode {
  const { leave, locked, needed, onDismissNeed, onSettled } = props;
  const { provider, standing } = props;
  const settled = standing === null && !needed;
  useEffect(() => {
    if (settled) onSettled(provider);
  }, [settled, onSettled, provider]);
  if (standing === null) return null;
  const held = locked && leave?.label === "Cancel";
  return (
    <ServiceLine
      label={leave === null ? "Dismiss" : leave.label}
      disabled={held || (leave?.disabled ?? false)}
      onDismiss={() => {
        if (leave === null) onDismissNeed(provider);
        else void leave.run();
      }}
    >
      {standing}
    </ServiceLine>
  );
}

function ServiceLine(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    // On the text's baseline, so the marks stay on its line when the button
    // wraps under it.
    <div className="flex max-w-full items-baseline gap-2 text-ui-sm text-foreground">
      <CircleAlert
        aria-hidden
        className="size-4 shrink-0 translate-y-0.75 text-warning-foreground"
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {props.children}
      </div>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="translate-y-px"
        aria-label={props.label}
        disabled={props.disabled}
        onClick={props.onDismiss}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}

function ServiceStopLine({
  payload,
  chat,
}: {
  readonly payload: HostNotificationBotServicePayload;
  readonly chat: ChatTileSessionValue;
}): ReactNode {
  switch (payload.cause) {
    case "credits":
      return <OutOfCredits chat={chat} />;
    case "sign_in":
      return <AccountStopped payload={payload} hostId={chat.hostId} />;
    // Its card says it.
    case "access_ended":
    case "post_failed":
      return null;
    default: {
      // A ReactNode may be undefined, so only this fails on an unlisted cause.
      const unlisted: never = payload.cause;
      return unlisted;
    }
  }
}

function OutOfCredits({
  chat,
}: {
  readonly chat: ChatTileSessionValue;
}): ReactNode {
  const handle = useExistingChatSessionHandle(
    chat.epicId,
    chat.address,
    chat.hostId,
  );
  return (
    <>
      <span className="min-w-0 truncate">Out of credits</span>
      {handle === null ? null : (
        <AddCredits handle={handle} hostId={chat.hostId} />
      )}
    </>
  );
}

/**
 * What ran out of credits: the failed turn, which keeps its account when the
 * chat has moved to another since, else the chat as it is now.
 */
function settingsOutOfCredits({
  chat,
  lastFailedAttempt,
}: Pick<
  ChatSessionState,
  "chat" | "lastFailedAttempt"
>): ChatRunSettings | null {
  const failed =
    lastFailedAttempt?.failure.reason === "billing"
      ? lastFailedAttempt.failedTuple
      : null;
  return namedTraycerAccount(failed) === null
    ? (chat?.settings ?? null)
    : failed;
}

function AddCredits(props: {
  readonly handle: ChatSessionStoreHandle;
  readonly hostId: string;
}): ReactNode {
  const settings = useStore(props.handle.store, settingsOutOfCredits);
  const billingUrl = useChatBillingUrl(settings, props.hostId);
  const openBillingPage = useOpenBillingPage();
  if (billingUrl === null) return null;
  return (
    <CreditRemedy>
      <ServiceRowButton
        quiet={false}
        onClick={(event) => openBillingPage(billingUrl, event)}
      >
        Add credits
        <ArrowUpRight aria-hidden />
      </ServiceRowButton>
    </CreditRemedy>
  );
}

/** Why the bot's AI account needs a person, as its computer lists it now. */
type AccountStop = "signed_out" | "switched_off" | "removed";

/**
 * An account nobody has listed yet, or an id the list cannot place, reads as
 * signed out. `profileId` is the id Settings opens the account by.
 */
function accountStopOf(
  list: ProvidersListResponse | undefined,
  payload: HostNotificationBotServicePayload,
): { readonly stop: AccountStop; readonly profileId: string | null } {
  const pinned = payload.profileId ?? null;
  const asPinned = { stop: "signed_out", profileId: pinned } as const;
  const provider = list?.providers.find(
    (entry) => entry.providerId === payload.providerId,
  );
  if (provider === undefined) return asPinned;
  const pin = resolveProfilePin(
    provider.profiles,
    removedProfilesForProvider(list, provider.providerId),
    pinned,
  );
  if (pin.kind === "removed") return { stop: "removed", profileId: null };
  const row = pin.kind === "row" ? pin.profile : null;
  const profileId =
    pin.kind === "terminal" && provider.localSignIn?.needsSignIn
      ? AMBIENT_PROFILE_ID_SENTINEL
      : (row?.profileId ?? pinned);
  if (!provider.enabled || row?.enabled === false)
    return { stop: "switched_off", profileId };
  return {
    stop: "signed_out",
    profileId: pin.kind === "unknown" ? null : profileId,
  };
}

const ACCOUNT_STOPS: Readonly<
  Record<
    AccountStop,
    { readonly text: (account: string | null) => string; readonly way: string }
  >
> = {
  signed_out: { text: signInRanOut, way: "Sign in again" },
  switched_off: {
    text: (account) => `${account ?? "Its AI account"} is switched off`,
    way: "Turn it on",
  },
  removed: {
    text: (account) => `${account ?? "Its AI account"} was removed`,
    way: "Pick another account",
  },
};

function AccountStopped({
  payload,
  hostId,
}: {
  readonly payload: HostNotificationBotServicePayload;
  readonly hostId: string;
}): ReactNode {
  const { openSettings } = useSystemTabModalActions();
  const providers = useProvidersListForClient(useTabHostClient(), {
    enabled: true,
    subscribed: true,
  });
  const { stop, profileId } = accountStopOf(providers.data, payload);
  const { text, way } = ACCOUNT_STOPS[stop];
  const leaveStop = (): void => {
    const provider = providerIdSchema.safeParse(payload.providerId);
    if (provider.success) {
      const harnessId = providerIdToGuiHarnessId(provider.data);
      // Another account is chosen in the chat's model picker.
      if (
        stop === "removed" &&
        openActiveModelPickerForHarness(harnessId, null)
      )
        return;
    }
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId,
      provider: provider.success
        ? {
            harnessId: providerIdToGuiHarnessId(provider.data),
            profileId,
            startSignIn: profileId !== null && stop === "signed_out",
            tab: "usage",
          }
        : undefined,
    });
  };
  return (
    <>
      <span className="min-w-0 truncate">{text(payload.account)}</span>
      <ServiceRowButton quiet={false} onClick={leaveStop}>
        {way}
      </ServiceRowButton>
    </>
  );
}

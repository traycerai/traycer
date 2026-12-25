import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, CircleAlert, X } from "lucide-react";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { useCanEditProposals } from "@/components/chat/segments/trigger-proposal-context";
import { ServiceRowFor } from "@/components/chat/service-rows/service-rows";
import { useServiceRowBot } from "@/components/chat/service-rows/use-service-row-bot";
import { ServiceRowButton } from "@/components/task-bots/bot-channels/service-row";
import { Button } from "@/components/ui/button";
import { usePlatformBillingUrl } from "@/hooks/auth/use-platform-billing-url";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useOpenLink } from "@/lib/links/open-link";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { cn } from "@/lib/utils";
import {
  needsYouItemChatId,
  signInRanOut,
  useFiledNeedsYouItems,
} from "@/stores/notifications/needs-you-items";
import { useBotServiceNeedsStore } from "@/stores/task-bots/bot-service-needs-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

interface ServiceStop {
  /** This occurrence of the cause: one that comes back later is drawn again. */
  readonly key: string;
  readonly payload: HostNotificationBotServicePayload;
}

/**
 * What keeps the bot of this chat from answering in a chat service, under its
 * last message: one line for each cause, with the way out of it.
 */
export function BotServiceLines(): ReactNode {
  const session = useChatTileSession();
  const epicId = session?.epicId ?? null;
  const address = session?.address ?? null;
  const chatId = typeof address === "string" ? address : address?.chatId;
  const scope = useMemo(() => (epicId === null ? null : { epicId }), [epicId]);
  const items = useFiledNeedsYouItems(scope);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const readingWidth = useReadingWidthStyle();
  const stops = items.flatMap((item): ServiceStop[] => {
    const payload = item.row.botService ?? null;
    if (payload === null || needsYouItemChatId(item) !== chatId) return [];
    const key = `${item.row.feedId}@${String(item.createdAt)}`;
    return dismissed.has(key) ? [] : [{ key, payload }];
  });
  const kept = useServicesKeepingOut(epicId, chatId ?? null);
  const bot = useServiceRowBot();
  const canEdit = useCanEditProposals();
  const dismiss = (key: string): void => {
    setDismissed((prior) => new Set([...prior, key]));
  };
  if (session === null || stops.length + kept.length === 0) return null;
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
          onDismiss={() => dismiss(key)}
        >
          {payload.cause === "credits" ? (
            <OutOfCredits />
          ) : (
            <SignInRanOut payload={payload} hostId={session.hostId} />
          )}
        </ServiceLine>
      ))}
      {bot === null
        ? null
        : kept.map((provider) => (
            <ServiceRowFor
              key={provider}
              catalogueId={provider}
              bot={bot}
              canEdit={canEdit}
              look="line"
            >
              {({ standing, leave }) =>
                standing === null || dismissed.has(provider) ? null : (
                  <ServiceLine
                    label={leave === null ? "Dismiss" : leave.label}
                    disabled={leave?.disabled ?? false}
                    onDismiss={leave?.run ?? (() => dismiss(provider))}
                  >
                    {standing}
                  </ServiceLine>
                )
              }
            </ServiceRowFor>
          ))}
    </div>
  );
}

/**
 * The services that kept this chat's bot out since the chat was opened. One
 * stays once its cause is gone: its row still says what the way out began,
 * and says nothing once the bot is in.
 */
function useServicesKeepingOut(
  epicId: string | null,
  chatId: string | null,
): ReadonlyArray<string> {
  const needs = useBotServiceNeedsStore(({ byTask }) =>
    epicId === null ? undefined : byTask.get(epicId),
  );
  const [seen, setSeen] = useState<ReadonlyArray<string>>([]);
  const fresh = (needs ?? []).filter(
    (need) => need.chatId === chatId && !seen.includes(need.provider),
  );
  if (fresh.length === 0) return seen;
  const all = [...seen, ...fresh.map(({ provider }) => provider)];
  setSeen(all);
  return all;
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

function OutOfCredits(): ReactNode {
  const billingUrl = usePlatformBillingUrl();
  const openLink = useOpenLink();
  return (
    <>
      <span className="min-w-0 truncate">Out of credits</span>
      <ServiceRowButton
        quiet={false}
        onClick={(event) => {
          void openLink(billingUrl, "account", event);
        }}
      >
        Add credits
        <ArrowUpRight aria-hidden />
      </ServiceRowButton>
    </>
  );
}

function SignInRanOut({
  payload,
  hostId,
}: {
  readonly payload: HostNotificationBotServicePayload;
  readonly hostId: string;
}): ReactNode {
  const { openSettings } = useSystemTabModalActions();
  const signInAgain = (): void => {
    const provider = providerIdSchema.safeParse(payload.providerId);
    if (provider.success) {
      const harnessId = providerIdToGuiHarnessId(provider.data);
      const focus = useProvidersFocusStore.getState();
      const profileId = payload.profileId ?? null;
      if (profileId === null) {
        focus.setHostHarnessFocus({ harnessId, hostId });
      } else {
        focus.setProfileFocus({
          harnessId,
          hostId,
          profileId,
          startSignIn: true,
        });
      }
    }
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  return (
    <>
      <span className="min-w-0 truncate">{signInRanOut(payload.account)}</span>
      <ServiceRowButton quiet={false} onClick={signInAgain}>
        Sign in again
      </ServiceRowButton>
    </>
  );
}

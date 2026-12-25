import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, CircleAlert, X } from "lucide-react";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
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
  if (session === null || stops.length === 0) return null;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex flex-col items-start gap-1 pb-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {stops.map(({ key, payload }) => (
        <div
          key={key}
          className="flex max-w-full items-center gap-2 text-ui-sm text-foreground"
        >
          <CircleAlert
            aria-hidden
            className="size-4 shrink-0 text-warning-foreground"
          />
          {payload.cause === "credits" ? (
            <OutOfCredits />
          ) : (
            <SignInRanOut payload={payload} hostId={session.hostId} />
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss"
            onClick={() => {
              setDismissed((prior) => new Set([...prior, key]));
            }}
          >
            <X aria-hidden />
          </Button>
        </div>
      ))}
    </div>
  );
}

function OutOfCredits(): ReactNode {
  const billingUrl = usePlatformBillingUrl();
  const openLink = useOpenLink();
  return (
    <>
      <span className="min-w-0 truncate">Out of credits</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={(event) => {
          void openLink(billingUrl, "account", event);
        }}
      >
        Add credits
        <ArrowUpRight aria-hidden />
      </Button>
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
      <Button type="button" size="xs" variant="outline" onClick={signInAgain}>
        Sign in again
      </Button>
    </>
  );
}

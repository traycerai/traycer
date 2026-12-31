import { cn } from "@/lib/utils";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ChatComposerBannerPortal } from "@/components/chat/composer/chat-composer-banner-portal";
import type { ComposerTopBannerKind } from "@/components/chat/composer/chat-composer-top-banner";
import type { HostRpcRegistry } from "@/lib/host";
import {
  returnBannerLowUsage,
  type ComposerRateLimitAdvisory,
} from "./fallback-return-low-usage";
import {
  fallbackGraceCardVisible,
  fallbackWaitingCardVisible,
  type ChatProviderFallbackState,
} from "./fallback-state";
import { RoutingCard } from "./routing-card";

/**
 * The composer's two routing-card slots: the live traversal's card (countdown
 * or waiting) and the switch-back offer. Both draw the one `RoutingCard`.
 *
 * Extracted from `ChatComposerImpl` rather than inlined there for two reasons,
 * and the second is the one that matters.
 *
 * The composer is a shared file that was already near its complexity ceiling,
 * and six branch points for a feature that renders nothing on the overwhelming
 * majority of chats is not where that budget should go.
 *
 * And the inline version had a real defect. It read
 * `waitingCardVisible ? <Waiting/> : <Grace/>` - a FALL-THROUGH, under a
 * comment claiming the opposite: that the two predicates are kept separate
 * "so a traversal state that neither claims must fail to render rather than
 * fall through to whichever branch happens to be last." A sixth traversal
 * state added upstream would have rendered a countdown describing a state it
 * knows nothing about. Here each predicate is checked on its own and an
 * unclaimed state renders nothing, which is what the comment always said.
 */
export function ChatComposerFallbackBanners({
  topBannerKind,
  fallback,
  rateLimitAdvisory,
  client,
  chatId,
  epicId,
  hostId,
  canAct,
}: {
  readonly topBannerKind: ComposerTopBannerKind;
  readonly fallback: ChatProviderFallbackState;
  /**
   * Use the composer's own advisory so the return banner absorbs only a
   * warning the composer would show. returnBannerLowUsage also checks
   * that it names the account in the offer's fallback tuple.
   */
  readonly rateLimitAdvisory: ComposerRateLimitAdvisory | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly chatId: string;
  /** The home composer has no epic or traversal, so neither slot renders. */
  readonly epicId: string | null;
  readonly hostId: string;
  readonly canAct: boolean;
}) {
  if (epicId === null) return null;
  return (
    <>
      <FallbackPendingBanner
        visible={topBannerKind === "fallback"}
        pending={fallback.pending}
        client={client}
        chatId={chatId}
        epicId={epicId}
        hostId={hostId}
        canAct={canAct}
      />
      <FallbackReturnBannerSlot
        visible={topBannerKind === "fallback-return"}
        offer={fallback.pendingReturn}
        rateLimitAdvisory={rateLimitAdvisory}
        client={client}
        chatId={chatId}
        epicId={epicId}
        hostId={hostId}
        canAct={canAct}
      />
    </>
  );
}

// Check waiting and countdown independently so a new traversal state
// cannot fall through to a countdown.
function FallbackPendingBanner({
  visible,
  pending,
  client,
  chatId,
  epicId,
  hostId,
  canAct,
}: {
  readonly visible: boolean;
  readonly pending: ChatProviderFallbackState["pending"];
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly chatId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly canAct: boolean;
}) {
  // Live chat.subscribe@1.10 frames keep the key and clear its value with
  // undefined. Checking key presence would leave the card open. There is
  // no separate hide control.
  if (!visible || pending === undefined) return null;
  if (fallbackWaitingCardVisible(pending)) {
    return (
      <FallbackBannerSlot>
        <RoutingCard
          state={{ kind: "waiting", pending }}
          client={client}
          chatId={chatId}
          epicId={epicId}
          hostId={hostId}
          canAct={canAct}
        />
      </FallbackBannerSlot>
    );
  }
  if (fallbackGraceCardVisible(pending)) {
    return (
      <FallbackBannerSlot>
        <RoutingCard
          state={{ kind: "countdown", pending }}
          client={client}
          chatId={chatId}
          epicId={epicId}
          hostId={hostId}
          canAct={canAct}
        />
      </FallbackBannerSlot>
    );
  }
  return null;
}

function FallbackReturnBannerSlot({
  visible,
  offer,
  rateLimitAdvisory,
  client,
  chatId,
  epicId,
  hostId,
  canAct,
}: {
  readonly visible: boolean;
  readonly offer: ChatProviderFallbackState["pendingReturn"];
  readonly rateLimitAdvisory: ComposerRateLimitAdvisory | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly chatId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly canAct: boolean;
}) {
  if (!visible || offer === undefined) return null;
  return (
    <FallbackBannerSlot>
      <RoutingCard
        state={{
          kind: "return",
          offer,
          lowUsage: returnBannerLowUsage(
            rateLimitAdvisory,
            offer.fallbackTuple,
          ),
        }}
        client={client}
        chatId={chatId}
        epicId={epicId}
        hostId={hostId}
        canAct={canAct}
      />
    </FallbackBannerSlot>
  );
}

/**
 * Keep the full-width layer transparent to paint and pointer events so the
 * transcript scrollbar and edges stay usable. Both slots restore pointer
 * handling and the opaque background only in the centered column.
 */
function FallbackBannerSlot({ children }: { readonly children: ReactNode }) {
  const readingWidth = useReadingWidthStyle();
  return (
    <ChatComposerBannerPortal>
      <div className="pointer-events-none px-4">
        <div
          className={cn(
            "pointer-events-auto mx-auto w-full bg-canvas pt-4",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          {children}
        </div>
      </div>
    </ChatComposerBannerPortal>
  );
}

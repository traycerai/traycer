import { use, useState, type ReactNode } from "react";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { TriedEvent } from "@traycer/protocol/persistence/epic/outside-conversation";
import { ChatSendButton } from "@/components/chat/chat-send-button";
import { useChatSendOffReason } from "@/components/chat/chat-send-off-reason-context";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useSampledNow } from "@/lib/relative-time";
import {
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import type { NextStepActionHandler } from "./next-steps-action-group";
import {
  pastEventFindUnitId,
  pastEventLines,
  tryEventPrompt,
  type PastEvents,
} from "./past-events";
import { UsedReplyNextStepsContext } from "./used-reply-next-steps";

/**
 * The past incidents a bot offers to work on, so the person sees how it does.
 * A press sends the person's own message through the chat's own send, as a next
 * step does, and that incident then shows as used. A phone asks first.
 */
export function PastEventsCard(props: {
  readonly blockId: string;
  readonly past: PastEvents;
  readonly actionHandler: NextStepActionHandler | null;
}): ReactNode {
  const { blockId, past } = props;
  const phone = useIsMobileViewport();
  const [chosen, setChosen] = useOpenedByFind(
    useCardFind(blockId),
    useState(false),
  );
  const service = connectorHeaderLabel(connectorProviderLabel(past.provider));
  if (phone && !chosen) {
    return (
      <div data-mobile-shell-touch-scope="" data-find-skip="">
        <Button type="button" size="sm" onClick={() => setChosen(true)}>
          Choose an incident
        </Button>
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label={`Recent ${service} incidents`}
      data-testid="past-events"
      data-mobile-shell-touch-scope=""
      className="@container w-full max-w-140 min-w-0 rounded-lg border border-input px-3.5 py-1 text-ui-sm"
    >
      <PastEventRows
        blockId={blockId}
        past={past}
        actionHandler={props.actionHandler}
      />
    </div>
  );
}

function PastEventRows(props: {
  readonly blockId: string;
  readonly past: PastEvents;
  readonly actionHandler: NextStepActionHandler | null;
}): ReactNode {
  const { blockId, past, actionHandler } = props;
  const now = useSampledNow();
  const offReason = useChatSendOffReason();
  // Off while the person's message for it is queued, held or in the chat. The
  // card keeps nothing of its own: a row the list dropped comes back right.
  const sent = use(UsedReplyNextStepsContext).get(blockId);
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {past.events.map((event, index) => {
        const { title, facts } = pastEventLines(event, now);
        const tried: TriedEvent = { ...event, provider: past.provider };
        const prompt = tryEventPrompt(tried);
        const used = sent?.has(prompt) === true;
        const canSend = actionHandler?.canSend === true && !used;
        return (
          <li
            key={event.id}
            className="flex min-w-0 items-center gap-2.5 py-2 not-first:border-t not-first:border-border"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                data-chat-find-unit={pastEventFindUnitId(blockId, event.id)}
                className="truncate font-medium"
              >
                {title}
              </span>
              <span
                // It names the day as seen from now, which Find doesn't count.
                data-find-skip=""
                className="text-ui-xs wrap-anywhere text-muted-foreground"
              >
                {facts}
              </span>
            </div>
            <ChatSendButton
              type="button"
              label={null}
              size="sm"
              variant={index === 0 ? "default" : "outline"}
              className="@max-md:min-h-11"
              aria-label={`Try this: ${title}`}
              disabled={!canSend}
              offReason={actionHandler !== null && !used ? offReason : null}
              onClick={() => {
                if (actionHandler === null || !canSend) return;
                void actionHandler.onSend({ id: event.id, prompt, tried });
              }}
            >
              Try this
            </ChatSendButton>
          </li>
        );
      })}
    </ul>
  );
}

import { ListStart } from "lucide-react";
import { useEffect, useId, type ReactNode } from "react";
import { useStore } from "zustand";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import { cn } from "@/lib/utils";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import { ChatDockCompactChip } from "./chat-dock-compact-chip";
import type { ChatDockRequestsLine } from "./chat-dock-compact-context";
import { NextStepsList, type LiveNextStepActions } from "./chat-next-steps";
import { useScopedChatSession } from "./use-open-chat-requests";

export function useNextStepsDock(
  epicId: string,
  chatId: string,
  actions: LiveNextStepActions | undefined,
): { readonly line: ChatDockRequestsLine | null; readonly sheet: ReactNode } {
  const store = useScopedChatSession();
  const offer = useStore(store, (state) => state.liveNextSteps);
  const listId = useId();
  const key = chatDockKey(epicId, chatId);
  const openId = useChatDockOpenStore((state) => {
    const entry = state.openByChat.get(key);
    return typeof entry === "object" && "nextSteps" in entry
      ? entry.nextSteps
      : null;
  });
  const setOpen = useChatDockOpenStore((state) => state.setNextStepsList);
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const offerId = offer?.id;
  useEffect(() => {
    if (openId !== null && openId !== offerId) setOpen(key, null);
  }, [key, offerId, openId, setOpen]);
  if (offer === null || actions === undefined)
    return { line: null, sheet: null };
  const open = openId === offer.id;
  const detail = `${offer.steps.length} ${offer.steps.length === 1 ? "step" : "steps"}`;
  const label = `Next steps, ${detail}`;
  const icon = <ListStart className="size-3.5 shrink-0" aria-hidden />;
  const toggle = (): void => {
    setOpen(key, open ? null : offer.id);
  };
  const list = open ? (
    <NextStepsList actions={actions} offer={offer} listId={listId} />
  ) : null;
  return {
    line: {
      section: {
        key: "next-steps",
        testId: "chat-dock-next-steps-chip",
        segmentId: null,
        icon,
        name: "Next steps",
        text: String(offer.steps.length),
        words: (
          <span className="whitespace-nowrap text-ui-xs font-medium">
            Next steps {offer.steps.length}
          </span>
        ),
        tone: "default",
        working: false,
        lineDeltas: null,
        awake: false,
        label,
        detail,
        open,
        controls: open ? listId : null,
        pulseToken: offer.id,
        toggle,
      },
      list,
    },
    sheet: (
      <Drawer
        direction="bottom"
        open={open}
        onOpenChange={(next) => setOpen(key, next ? offer.id : null)}
      >
        <ChatDockCompactChip
          variant="pill"
          tone="default"
          icon={icon}
          text={String(offer.steps.length)}
          working={false}
          lineDeltas={null}
          awake={false}
          label={label}
          tooltipLines={{ name: "Next steps", detail }}
          pulseToken={offer.id}
          expanded={open}
          controls={open ? listId : null}
          more={0}
          testId="chat-next-steps-sheet-chip"
          onClick={toggle}
        />
        <DrawerContent
          data-theme={themePreset}
          className={cn(resolvedTheme === "dark" && "dark")}
        >
          <DrawerTitle className="sr-only">Next steps</DrawerTitle>
          <div className="pb-safe-bottom-gutter">{list}</div>
        </DrawerContent>
      </Drawer>
    ),
  };
}

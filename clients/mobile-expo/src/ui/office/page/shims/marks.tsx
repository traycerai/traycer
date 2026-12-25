import type { ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  BotMascotFrame,
  type BotMascotSize,
} from "@/components/task-bots/bot-mascot-frame";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { chatMascot, MASCOT_AT_REST } from "@/lib/task-bots/mascot-mark";
import { useMemo } from "react";
import { useValue } from "../../../tools/page/host";
import { facts } from "../facts";

/** Each agent is one record of the open task, on the computer it names. */
export const sameTaskChatHost = () => true;

export function useTaskBotAppearances() {
  const { looks } = useValue(facts);
  return useMemo(() => {
    const bots = new Map<
      string,
      { readonly appearance: ChatAppearance | null; readonly hostId: null }
    >();
    for (const [id, { mark, appearance }] of Object.entries(looks))
      if (mark === "bot") bots.set(id, { appearance, hostId: null });
    return bots;
  }, [looks]);
}

export function TaskChatTabIcon({
  tab,
  worker,
  fallback,
  mascotSize,
}: {
  readonly tab: { readonly chatId: string };
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
  readonly mascotSize: BotMascotSize;
}) {
  const agent = useValue(facts).looks[tab.chatId];
  if (agent?.mark === "bot")
    return (
      <BotMascotFrame
        mascot={chatMascot(tab.chatId, agent.appearance)}
        pose={MASCOT_AT_REST}
        size={mascotSize}
        testId="mascot"
      />
    );
  if (agent?.mark === "thread") return <ThreadMark className="size-3.5" />;
  return agent?.mark === "agent" ? worker : fallback;
}

export function EpicNodeTabIcon({
  node,
  defaultIcon,
}: {
  readonly node: { readonly id: string };
  readonly defaultIcon: ReactNode;
}) {
  const working = useValue(facts).activity[node.id] !== undefined;
  if (working)
    return (
      <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary" />
    );
  return defaultIcon ?? null;
}

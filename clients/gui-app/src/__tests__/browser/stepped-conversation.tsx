import { useLayoutEffect, useState, type ReactNode } from "react";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { SavedConversation, type HiddenChat } from "./saved-conversation";

declare global {
  interface Window {
    /** Brings a `SteppedConversation`'s next messages. */
    __nextMessage?: () => void;
    __loadEarlierActivity?: () => void;
    /** Leaves a `SteppedConversation`'s tab, or with `null` comes back to it. */
    __hideChat?: (hidden: HiddenChat | null) => void;
  }
}

/** A bot's conversation that opens with its first step, the rest still to come. */
export function SteppedConversation(props: {
  readonly botName: string;
  readonly earlier: readonly Message[];
  readonly eventsFor: (messages: readonly Message[]) => readonly ChatEvent[];
  readonly steps: ReadonlyArray<ReadonlyArray<Message>>;
}): ReactNode {
  const { botName, steps } = props;
  const [history, setHistory] = useState(false);
  const [shown, setShown] = useState(1);
  const [hidden, setHidden] = useState<HiddenChat | null>(null);
  useLayoutEffect(() => {
    window.__loadEarlierActivity = () => setHistory(true);
    window.__hideChat = setHidden;
    window.__nextMessage = () => setShown((count) => count + 1);
  }, []);
  const messages = [
    ...(history ? props.earlier : []),
    ...steps.slice(0, shown).flat(),
  ];
  return (
    <SavedConversation
      botName={botName}
      kind="bot"
      messages={messages}
      events={props.eventsFor(messages)}
      hidden={hidden}
    />
  );
}

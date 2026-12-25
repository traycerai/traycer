import { useLayoutEffect, useState, type ReactNode } from "react";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { SavedConversation, type HiddenChat } from "./saved-conversation";

declare global {
  interface Window {
    /** Brings a `SteppedConversation`'s next messages. */
    __nextMessage?: () => void;
    /** Leaves a `SteppedConversation`'s tab, or with `null` comes back to it. */
    __hideChat?: (hidden: HiddenChat | null) => void;
  }
}

/** A bot's conversation that opens with its first step, the rest still to come. */
export function SteppedConversation(props: {
  readonly botName: string;
  readonly steps: ReadonlyArray<ReadonlyArray<Message>>;
}): ReactNode {
  const { botName, steps } = props;
  const [shown, setShown] = useState(1);
  const [hidden, setHidden] = useState<HiddenChat | null>(null);
  useLayoutEffect(() => {
    window.__hideChat = setHidden;
    window.__nextMessage = () => setShown((count) => count + 1);
  }, []);
  return (
    <SavedConversation
      botName={botName}
      kind="bot"
      messages={steps.slice(0, shown).flat()}
      hidden={hidden}
    />
  );
}

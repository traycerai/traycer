import { useLayoutEffect, useState, type ReactNode } from "react";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { SavedConversation } from "./saved-conversation";

declare global {
  interface Window {
    /** Brings a `SteppedConversation`'s next messages. */
    __nextMessage?: () => void;
  }
}

/** A bot's conversation that opens with its first step, the rest still to come. */
export function SteppedConversation(props: {
  readonly botName: string;
  readonly steps: ReadonlyArray<ReadonlyArray<Message>>;
}): ReactNode {
  const { botName, steps } = props;
  const [shown, setShown] = useState(1);
  useLayoutEffect(() => {
    window.__nextMessage = () => setShown((count) => count + 1);
  }, []);
  return (
    <SavedConversation
      botName={botName}
      kind="bot"
      messages={steps.slice(0, shown).flat()}
    />
  );
}

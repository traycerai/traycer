import { useState } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setBotConfirmSkipped,
  type BotLeaveWindow,
} from "@/stores/task-bots/bot-rules-list-store";

/** One window's "Don't ask again". */
export interface BotRulesListChoice {
  readonly dontAsk: boolean;
  readonly setDontAsk: (dontAsk: boolean) => void;
  /** Keeps a ticked box: it takes effect with the confirm, never with Cancel. */
  readonly keep: () => void;
}

export function useBotRulesListChoice(
  window: BotLeaveWindow,
): BotRulesListChoice {
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const [dontAsk, setDontAsk] = useState(false);
  return {
    dontAsk,
    setDontAsk,
    keep: () => {
      if (dontAsk && viewerId !== null) {
        setBotConfirmSkipped(viewerId, window, true);
      }
    },
  };
}

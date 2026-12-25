import { useState } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  botRulesListHidden,
  hideBotRulesList,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";

/** One window's "Don't ask again": the box, and what it did before. */
export interface BotRulesListChoice {
  /** Whether the person ticked it on this device before this window opened. */
  readonly hidden: boolean;
  readonly dontAsk: boolean;
  readonly setDontAsk: (dontAsk: boolean) => void;
  /** Keeps a ticked box: it takes effect with the confirm, never with Cancel. */
  readonly keep: () => void;
}

export function useBotRulesListChoice(): BotRulesListChoice {
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  // As of the open, so confirming does not pull the list from the window.
  const [seen] = useState(() => useBotRulesListStore.getState().seen);
  const [dontAsk, setDontAsk] = useState(false);
  return {
    hidden: viewerId !== null && botRulesListHidden(seen, viewerId),
    dontAsk,
    setDontAsk,
    keep: () => {
      if (dontAsk && viewerId !== null) hideBotRulesList(viewerId);
    },
  };
}

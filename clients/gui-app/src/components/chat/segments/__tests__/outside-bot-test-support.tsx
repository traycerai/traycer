import type { ReactNode } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";

export const OUTSIDE_EPIC_ID = "epic-outside";
export const OUTSIDE_BOT_ID = "bot-reviewer";

/** `ui` in the chat tile of the bot Reviewer, over its task's real store. */
export function renderInBotChat(ui: ReactNode): RenderResult & {
  /** `next` in the same tile, for a `rerender`. */
  readonly again: (next: ReactNode) => ReactNode;
} {
  warmEpic(OUTSIDE_EPIC_ID, [
    chatProjection(OUTSIDE_BOT_ID, { title: "Reviewer", chatKind: "bot" }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(OUTSIDE_EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  const tile = (inner: ReactNode): ReactNode => (
    <EpicSessionContext value={handle}>
      <ChatTileSessionContext
        value={{
          epicId: OUTSIDE_EPIC_ID,
          address: OUTSIDE_BOT_ID,
          hostId: "host-a",
        }}
      >
        {inner}
      </ChatTileSessionContext>
    </EpicSessionContext>
  );
  return { ...render(tile(ui)), again: tile };
}

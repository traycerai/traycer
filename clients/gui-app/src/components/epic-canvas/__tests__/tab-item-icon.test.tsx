import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * The canvas strip's chat tab icon over a real open task: the record-stated
 * mark, and for a tab it leaves alone the icon the strip drew before.
 */

const EPIC_ID = "epic-tab-item-icon";
const VIEWER_ID = "viewer";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function renderIcon(tab: EpicCanvasTileRef): HTMLElement {
  warmEpic(EPIC_ID, [
    chatProjection("bot-x", { chatKind: "bot", userId: VIEWER_ID }),
    chatProjection("thread-x", {
      chatKind: "thread",
      threadOf: "bot-x",
      userId: VIEWER_ID,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  const { container } = render(
    <TabItemIcon
      taskPane
      epicId={EPIC_ID}
      tab={tab}
      titleGenerationPending={false}
      browserPresentation={null}
    />,
    { wrapper: Session },
  );
  return container;
}

function publishedCopy(ownerUserId: string): EpicCanvasTileRef {
  return makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: "thread-x",
    ownerUserId,
    ownerHostId: "host-a",
    name: "A thread",
    hostId: "host-a",
  });
}

describe("TabItemIcon in a task pane", () => {
  it("keeps the lineage-aware icon it drew before for a collaborator's published tab that shares the id of the viewer's own thread", () => {
    // Not the viewer's row, so its stated kind does not decide. The viewer's
    // row under the same id names a bot it is a thread of: the strip drew the
    // thread mark for it, never that bot's mascot.
    const icon = renderIcon(publishedCopy("collaborator"));
    expect(icon.querySelector('[data-testid="thread-tab-mark"]')).toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(icon.querySelector(".lucide-messages-square")).not.toBeNull();
  });

  it("draws the stated thread's mark for the viewer's own published thread", () => {
    const icon = renderIcon(publishedCopy(VIEWER_ID));
    expect(
      icon.querySelector('[data-testid="thread-tab-mark"]'),
    ).not.toBeNull();
  });

  it("draws a stated bot's own mascot for its live tab", () => {
    const icon = renderIcon({
      id: "bot-x",
      instanceId: "bot-x",
      type: "chat",
      name: "Bot",
      hostId: "host-a",
    });
    expect(
      icon.querySelector('[data-testid="bot-mascot-bot-x"]'),
    ).not.toBeNull();
  });
});

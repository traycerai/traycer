import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

const { NewConversationModalAction } =
  await import("../new-conversation-modal");

afterEach(() => {
  cleanup();
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
});

describe("<NewConversationModalAction />", () => {
  it("opens the modal for the epic and tab", () => {
    render(
      <NewConversationModalAction
        epicId="epic-1"
        tabId="tab-1"
        parentId={null}
        size="icon-sm"
        disabled={false}
        disabledTooltip={null}
        triggerLabel="New agent"
        triggerTestId="new-agent"
        actionRevealClassName=""
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "New agent" }));

    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
    });
  });
});

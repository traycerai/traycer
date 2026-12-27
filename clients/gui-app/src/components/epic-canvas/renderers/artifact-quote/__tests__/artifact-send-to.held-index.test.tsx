/** The selection bar's Send to across a hold of the task's index. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { subscribeEditorOverlay } from "@/editor-core/editor-overlay-scope";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { ArtifactSendTo } from "../artifact-send-to";

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const editors: Editor[] = [];
const unsubscribes: (() => void)[] = [];

/** A mounted editor with its whole body selected, as the selection bar finds it. */
function selectedEditor(): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [StarterKit],
    content: "<p>The selected sentence.</p>",
  });
  editors.push(editor);
  unsubscribes.push(subscribeEditorOverlay(editor, () => undefined));
  editor.commands.selectAll();
  return editor;
}

/** The content a "New bot" press put in the new conversation's draft. */
function quotedDraft(): string | undefined {
  const content =
    useNewConversationModalStore.getState().draftPatchesByEpicId[TASK_EPIC_ID]
      ?.content;
  return content === undefined ? undefined : JSON.stringify(content);
}

function resetDrafts(): void {
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  for (const editor of editors.splice(0)) editor.destroy();
  disposeIndexLaneTask();
  resetDrafts();
});

describe("the selection bar's Send to across a hold of the task's index", () => {
  it("never quotes the artifact as untitled during the hold", async () => {
    const lane = indexLaneWith([
      entryOf("ticket-1", { kind: "ticket", title: "Pinned ticket" }),
    ]);
    const editor = selectedEditor();
    render(
      <InIndexLaneTask>
        <TabHostProvider hostId="tab-host">
          <ArtifactSendTo
            epicId={TASK_EPIC_ID}
            viewTabId="tab-1"
            artifactId="ticket-1"
            artifactKind="ticket"
            editor={editor}
            menuContainer={null}
            canAct={() => true}
          />
        </TabHostProvider>
      </InIndexLaneTask>,
    );
    const user = userEvent.setup();
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "New bot" }));
    expect(quotedDraft()).toContain("Pinned ticket");
    resetDrafts();

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();
    act(() => {
      editor.commands.selectAll();
    });

    // Whether it can be pressed at all is the fix's choice.
    const send = screen.queryByRole("button", { name: "New bot" });
    if (send !== null) await user.click(send);
    const quoted = quotedDraft();
    if (quoted !== undefined) {
      expect(quoted).toContain("Pinned ticket");
      expect(quoted).toContain('"status":0');
    }
  });
});

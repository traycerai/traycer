/** A quote cites the artifact as its pin answers it, where the task is read through the index lane. */
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useArtifactQuoteActions } from "../use-artifact-quote-actions";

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

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <InIndexLaneTask>
      <TabHostProvider hostId="tab-host">{props.children}</TabHostProvider>
    </InIndexLaneTask>
  );
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
});

describe("useArtifactQuoteActions through the index lane", () => {
  it("builds the quote with the pinned title and status", async () => {
    const lane = indexLaneWith([
      entryOf("ticket-1", { kind: "ticket", title: "Pinned ticket" }),
    ]);
    const { result } = renderHook(
      () =>
        useArtifactQuoteActions({
          epicId: TASK_EPIC_ID,
          viewTabId: "tab-1",
          artifactId: "ticket-1",
          artifactKind: "ticket",
        }),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    act(() => {
      result.current.quoteToNewChat({
        blocks: [{ type: "paragraph", content: [] }],
      });
    });

    const draft = JSON.stringify(
      useNewConversationModalStore.getState().draftPatchesByEpicId[TASK_EPIC_ID]
        ?.content,
    );
    expect(draft).toContain("Pinned ticket");
    expect(draft).toContain('"status":0');
  });
});

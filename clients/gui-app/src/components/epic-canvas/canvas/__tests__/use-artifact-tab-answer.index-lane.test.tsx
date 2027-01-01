/** An artifact tab's answer from its row pin, where the task is read through the index lane. */
import { useEffect, type ReactElement } from "react";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { createDetachableIndex } from "@/components/epic-canvas/renderers/__tests__/detachable-index";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import {
  useArtifactTabAnswer,
  type ArtifactTabProtection,
} from "../use-artifact-tab-answer";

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

type TabKind = EpicCanvasTileRef["type"];

const UNPROTECTED: ArtifactTabProtection = {
  isPendingCreate: false,
  bodyHeld: false,
};

function Answer(props: {
  readonly id: string;
  readonly instanceId: string;
  readonly type: TabKind;
  readonly protection: ArtifactTabProtection;
}): ReactElement {
  const answer = useArtifactTabAnswer(
    { id: props.id, instanceId: props.instanceId, type: props.type },
    props.protection,
  );
  return <p role="status">{String(answer)}</p>;
}

function answer(): string | null {
  return screen.getByRole("status").textContent;
}

/** The lane has answered the artifact's pin, so a protected tab's "present" is not just the wait. */
async function pinAnswered(id: string): Promise<void> {
  await waitFor(() => {
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    expect(
      session === null
        ? null
        : indexPinOf(session.store.getState(), id)?.answer,
    ).toBeTruthy();
  });
}

function renderAnswer(
  id: string,
  protection: ArtifactTabProtection,
  type: TabKind,
): void {
  render(
    <InIndexLaneTask>
      <Answer
        id={id}
        instanceId="artifact-tab"
        type={type}
        protection={protection}
      />
    </InIndexLaneTask>,
  );
}

/** A phone slot keeps its body mounted as different tab instances take it. */
function slot(tab: Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">) {
  return (
    <InIndexLaneTask>
      <Answer {...tab} protection={UNPROTECTED} />
    </InIndexLaneTask>
  );
}

const ARTIFACT_TAB = {
  id: "doc",
  instanceId: "first-tab",
  type: "spec",
} as const;
const CHAT_TAB = { id: "chat", instanceId: "chat-tab", type: "chat" } as const;

let loseAccess: () => void;

function TaskAccess(): null {
  const handle = useMaybeOpenEpicHandle();
  useEffect(() => {
    loseAccess = () => handle?.store.setState({ accessLost: true });
  }, [handle]);
  return null;
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useArtifactTabAnswer", () => {
  it("waits for the first pin answer before deciding whether to draw the tile", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    await attachIndexLane(lane);
    lane.session.hold();
    renderAnswer("doc", UNPROTECTED, "spec");
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    expect(answer()).toBe("pending");
  });

  it("says deleted for a deletion marker and preserves a tab being created", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    renderAnswer("gone", UNPROTECTED, "spec");
    await waitFor(() => expect(answer()).toBe("deleted"));
    cleanup();

    renderAnswer("gone", { ...UNPROTECTED, isPendingCreate: true }, "spec");
    await pinAnswered("gone");
    expect(answer()).toBe("present");
  });

  it("says missing for an id the computer does not know, and present where it is being created or its body is held", async () => {
    indexLaneWith([]);
    renderAnswer("never", UNPROTECTED, "spec");
    await waitFor(() => expect(answer()).toBe("missing"));
    cleanup();

    renderAnswer("never", { ...UNPROTECTED, isPendingCreate: true }, "spec");
    await pinAnswered("never");
    expect(answer()).toBe("present");
    cleanup();

    renderAnswer("never", { ...UNPROTECTED, bodyHeld: true }, "spec");
    await pinAnswered("never");
    expect(answer()).toBe("present");
  });

  it("keeps the deleted notice through a hold until the restored row is confirmed", async () => {
    const row = entryOf("doc", {});
    const lane = indexLaneWith([row]);
    renderAnswer("doc", UNPROTECTED, "spec");
    await waitFor(() => expect(answer()).toBe("present"));
    act(() => lane.remove([markerOf("doc")]));
    await waitFor(() => expect(answer()).toBe("deleted"));

    act(() => lane.setIndexConfirmed(false));
    expect(answer()).toBe("deleted");

    act(() => {
      lane.upsert([row]);
      lane.setIndexConfirmed(true);
      lane.session.hold();
    });
    const controller = getEpicSessionController();
    await waitFor(() =>
      expect(
        controller
          .readArtifactIndexSession(TASK_EPIC_ID)
          ?.pinAnswerConfirmed("doc"),
      ).toBe(false),
    );
    expect(answer()).toBe("deleted");

    act(() => lane.session.resume());
    await waitFor(() => expect(answer()).toBe("present"));
  });

  it("shows a newly opened tile as pending while the prior live pin waits for confirmation", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    await attachIndexLane(lane);
    const controller = getEpicSessionController();
    const index = controller.readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("expected the active index");
    const release = index.acquirePin("doc", "row");
    try {
      await waitFor(() => expect(index.pinAnswerConfirmed("doc")).toBe(true));
      act(() => {
        lane.setIndexConfirmed(false);
        lane.remove([markerOf("doc")]);
        lane.mode = "queued";
        lane.setIndexConfirmed(true);
      });
      expect(controller.readArtifactIndexSession(TASK_EPIC_ID)).toBe(index);
      expect(index.pinAnswerConfirmed("doc")).toBe(false);
      expect(indexPinOf(index.store.getState(), "doc")?.answer?.state).toBe(
        "live",
      );

      renderAnswer("doc", UNPROTECTED, "spec");

      expect(answer()).toBe("pending");

      act(() => {
        lane.mode = "sync";
        lane.flush();
      });
      await waitFor(() => expect(answer()).toBe("deleted"));
    } finally {
      release();
    }
  });

  it("draws a second instance of the same artifact as pending in a reused slot", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    await attachIndexLane(lane);
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("expected the active index");
    const release = index.acquirePin("doc", "row");
    try {
      const { rerender } = render(slot(ARTIFACT_TAB));
      await waitFor(() => expect(answer()).toBe("present"));
      rerender(slot(CHAT_TAB));
      expect(answer()).toBe("null");

      act(() => {
        lane.setIndexConfirmed(false);
        lane.remove([markerOf("doc")]);
        lane.mode = "queued";
        lane.setIndexConfirmed(true);
      });
      expect(
        getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
      ).toBe(index);
      expect(index.pinAnswerConfirmed("doc")).toBe(false);

      rerender(slot({ ...ARTIFACT_TAB, instanceId: "second-tab" }));
      expect(answer()).toBe("pending");

      act(() => {
        lane.mode = "sync";
        lane.flush();
      });
      await waitFor(() => expect(answer()).toBe("deleted"));
    } finally {
      release();
    }
  });

  it("draws the same instance's deleted notice when it returns to a reused slot during a hold", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    const { rerender } = render(slot(ARTIFACT_TAB));
    await waitFor(() => expect(answer()).toBe("present"));
    act(() => lane.remove([markerOf("doc")]));
    await waitFor(() => expect(answer()).toBe("deleted"));

    rerender(slot(CHAT_TAB));
    expect(answer()).toBe("null");
    act(() => lane.setIndexConfirmed(false));
    rerender(slot(ARTIFACT_TAB));

    expect(answer()).toBe("deleted");
  });

  /** The tab's answer in a task whose index can be taken away from it. */
  async function renderPresentTab(type: TabKind) {
    const lane = indexLaneWith([entryOf("doc", {})]);
    const { DetachableIndex, detach } = createDetachableIndex();
    render(
      <InIndexLaneTask>
        <TaskAccess />
        <DetachableIndex>
          <Answer
            id="doc"
            instanceId="artifact-tab"
            type={type}
            protection={UNPROTECTED}
          />
        </DetachableIndex>
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(answer()).toBe("present"));
    act(() => detach(true));
    return { lane, detach };
  }

  /** The index comes back, and its pin on the tab has yet to be answered. */
  function comeBackUnanswered(
    lane: FakeEpicIndexLane,
    detach: (detached: boolean) => void,
  ): void {
    lane.mode = "queued";
    act(() => {
      lane.session.drop();
      lane.session.connect();
    });
    act(() => detach(false));
  }

  it("keeps an html tab present until a new session answers, which can still say deleted", async () => {
    const { lane, detach } = await renderPresentTab("html");
    expect(answer()).toBe("present");

    comeBackUnanswered(lane, detach);
    expect(answer()).toBe("present");

    act(() => {
      lane.remove([markerOf("doc")]);
      lane.mode = "sync";
      lane.flush();
    });
    await waitFor(() => expect(answer()).toBe("deleted"));
  });

  it("stops saying present once access to the task is lost", async () => {
    await renderPresentTab("html");
    expect(answer()).toBe("present");

    act(() => loseAccess());

    expect(answer()).toBe("pending");
  });

  it("stops saying present once another person signs in", async () => {
    await renderPresentTab("html");
    expect(answer()).toBe("present");

    act(() => {
      useAuthStore.getState().setSignedIn(
        {
          userId: "second-viewer",
          userName: "Second",
          email: "second@example.test",
        },
        { userId: "second-viewer", username: "Second" },
        [],
      );
    });

    expect(answer()).toBe("pending");
  });

  it("says pending for a document tab with no held body while the index is away", async () => {
    await renderPresentTab("spec");

    expect(answer()).toBe("pending");
  });

  it("draws a second instance of an html tab as pending while a new session has not answered", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    const { DetachableIndex, detach } = createDetachableIndex();
    const pane = (
      tab: Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">,
    ) => (
      <InIndexLaneTask>
        <DetachableIndex>
          <Answer {...tab} protection={UNPROTECTED} />
        </DetachableIndex>
      </InIndexLaneTask>
    );
    const tab = { ...ARTIFACT_TAB, type: "html" } as const;
    const { rerender } = render(pane(tab));
    await waitFor(() => expect(answer()).toBe("present"));
    act(() => detach(true));
    comeBackUnanswered(lane, detach);
    expect(answer()).toBe("present");

    rerender(pane({ ...tab, instanceId: "second-tab" }));

    expect(answer()).toBe("pending");
  });

  it("answers nothing for a chat tab, which the projection decides, and takes no pin for it", async () => {
    const lane = indexLaneWith([entryOf("chat-1", {})]);
    await attachIndexLane(lane);
    renderAnswer("chat-1", UNPROTECTED, "chat");

    expect(answer()).toBe("null");
    expect(lane.session.sentOfKind("pin")).toEqual([]);
  });
});

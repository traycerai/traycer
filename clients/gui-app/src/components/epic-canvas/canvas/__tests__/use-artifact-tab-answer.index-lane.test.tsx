/** An artifact tab's answer from its row pin, where the task is read through the index lane. */
import type { ReactElement } from "react";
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
  isSelfDeleted: false,
  isPendingCreate: false,
  bodyHeld: false,
  projectedPresent: false,
};

function Answer(props: {
  readonly id: string;
  readonly type: TabKind;
  readonly protection: ArtifactTabProtection;
}): ReactElement {
  const answer = useArtifactTabAnswer(
    { id: props.id, type: props.type },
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
      <Answer id={id} type={type} protection={protection} />
    </InIndexLaneTask>,
  );
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("useArtifactTabAnswer", () => {
  it("draws the tile for a live artifact", async () => {
    indexLaneWith([entryOf("doc", {})]);
    renderAnswer("doc", UNPROTECTED, "spec");

    await waitFor(() => expect(answer()).toBe("present"));
  });

  it("draws the tile while the pin has no answer, and never says deleted or missing", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    await attachIndexLane(lane);
    lane.session.hold();
    renderAnswer("doc", UNPROTECTED, "spec");
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    expect(answer()).toBe("present");
  });

  it("says deleted for a deletion marker, and present again where this device deleted it or is creating it", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    renderAnswer("gone", UNPROTECTED, "spec");
    await waitFor(() => expect(answer()).toBe("deleted"));
    cleanup();

    renderAnswer("gone", { ...UNPROTECTED, isSelfDeleted: true }, "spec");
    await pinAnswered("gone");
    expect(answer()).toBe("present");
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

  it("follows the pin from live to deleted", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    renderAnswer("doc", UNPROTECTED, "spec");
    await waitFor(() => expect(answer()).toBe("present"));

    act(() => lane.remove([markerOf("doc")]));

    await waitFor(() => expect(answer()).toBe("deleted"));
  });

  it("answers nothing for a chat tab, which the projection decides, and takes no pin for it", async () => {
    const lane = indexLaneWith([entryOf("chat-1", {})]);
    await attachIndexLane(lane);
    renderAnswer("chat-1", UNPROTECTED, "chat");

    expect(answer()).toBe("null");
    expect(lane.session.sentOfKind("pin")).toEqual([]);
  });
});

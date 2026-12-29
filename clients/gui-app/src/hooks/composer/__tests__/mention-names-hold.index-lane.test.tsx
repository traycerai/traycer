/**
 * The names of artifact mentions drawn outside their tasks' tabs, while a
 * task's index is held and once it no longer stands.
 */
import type { ReactElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  FakeEpicIndexLane,
  type FakeEpicIndexLaneSession,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  disposeIndexLaneTask,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import {
  installPagedIndexLane,
  type PagedIndexLane,
} from "@/lib/host/test-support/index-lane-session-rig";
import { createAppQueryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useMentionNamesInText } from "../use-mention-names-in-text";

const serving = vi.hoisted(() => ({ hostId: "host-test" }));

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
  useEffectiveHostId: () => serving.hostId,
  useDerivedEffectiveHostId: () => serving.hostId,
}));

const FIRST_EPIC = "epic-mention-first";
const SECOND_EPIC = "epic-mention-second";

/** The first task's index, with the second task's kept apart from it. */
class TwoTaskLane extends FakeEpicIndexLane {
  readonly second = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });

  override subscribe(
    method: string,
    params: unknown,
  ): FakeEpicIndexLaneSession {
    const forSecond =
      typeof params === "object" &&
      params !== null &&
      "epicId" in params &&
      params.epicId === SECOND_EPIC;
    return forSecond
      ? this.second.subscribe(method, params)
      : super.subscribe(method, params);
  }
}

let paged: PagedIndexLane | null = null;

beforeEach(() => {
  resetIndexLaneTask();
  serving.hostId = "host-test";
});
afterEach(() => {
  cleanup();
  paged?.restore();
  paged = null;
  disposeIndexLaneTask();
});

const TEXT = `See @spec:${FIRST_EPIC}/doc and @spec:${SECOND_EPIC}/doc now`;
const BOTH_NAMED = "See @Alpha doc and @Beta doc now";
const FIRST_UNNAMED = "See @artifact and @Beta doc now";

function Names(): ReactElement {
  return <p role="status">{useMentionNamesInText(TEXT, "kept")}</p>;
}

function shown(): string | null {
  return screen.getByRole("status").textContent;
}

async function renderNames() {
  const lane = new TwoTaskLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("doc", { title: "Alpha doc" })]);
  lane.second.upsert([entryOf("doc", { title: "Beta doc" })]);
  paged = installPagedIndexLane(lane, "onOpen");
  const queryClient = createAppQueryClient();
  const tree = (): ReactElement => (
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionTab epicId={FIRST_EPIC} tabId="tab-first">
        {null}
      </TestEpicSessionTab>
      <TestEpicSessionTab epicId={SECOND_EPIC} tabId="tab-second">
        {null}
      </TestEpicSessionTab>
      <Names />
    </QueryClientProvider>
  );
  const view = render(tree());
  await waitFor(() => expect(shown()).toBe(BOTH_NAMED));
  return { lane, rerender: () => view.rerender(tree()) };
}

describe("mention names while a task's index is held", () => {
  it.each([
    {
      name: "an unconfirmed index",
      start: (lane: FakeEpicIndexLane) => lane.setIndexConfirmed(false),
    },
    {
      name: "a dropped subscription",
      start: (lane: FakeEpicIndexLane) => lane.session.drop(),
    },
  ])("keeps both tasks' titles through $name", async (hold) => {
    const { lane } = await renderNames();

    act(() => hold.start(lane));

    expect(
      getEpicSessionController().readArtifactIndexSession(FIRST_EPIC),
    ).toBeNull();
    expect(shown()).toBe(BOTH_NAMED);
  });
});

describe("mention names once a task's index no longer stands", () => {
  it("drops the title when the lane moves to another epoch and the task is not re-served", async () => {
    const { lane } = await renderNames();
    act(() => lane.setIndexConfirmed(false));

    act(() => lane.changeAuthorityEpoch("epoch-2"));

    expect(shown()).toBe(FIRST_UNNAMED);
  });

  it("drops the title when access to the task is lost", async () => {
    await renderNames();
    const { handle } = getEpicSessionController().readTabSnapshot(
      FIRST_EPIC,
      "tab-first",
    );
    if (handle === null) throw new Error("the task has not opened");

    act(() => handle.store.setState({ accessLost: true }));

    expect(shown()).toBe(FIRST_UNNAMED);
  });

  it("drops the title when the task's session is replaced by a move", async () => {
    const { lane, rerender } = await renderNames();
    const controller = getEpicSessionController();
    const readHandle = () =>
      controller.readTabSnapshot(FIRST_EPIC, "tab-first").handle;
    const before = readHandle();
    // The successor's index never stands, so only the replaced one could name it.
    act(() => lane.setIndexConfirmed(false));
    expect(shown()).toBe(BOTH_NAMED);

    serving.hostId = "host-moved";
    rerender();

    await waitFor(() => expect(readHandle()).not.toBe(before));
    await waitFor(() => expect(shown()).toBe(FIRST_UNNAMED));
  });
});

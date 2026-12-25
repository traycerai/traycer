/**
 * Whether the artifact panel offers search, for a task read through the index
 * lane: its root level's total says whether the task holds an artifact, and a
 * total not stated yet says no. Driven through the real
 * `useArtifactSearchAvailable` under a real session served by the fake lane.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, type ReactNode } from "react";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

const EPIC_ID = "epic-search-availability";
const TAB_ID = "tab-search-availability";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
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

let rig: IndexLaneRig;
/** The value of every commit of the probe, in order. */
let offered: boolean[] = [];

function Probe(): ReactNode {
  const available = useArtifactSearchAvailable();
  useEffect(() => {
    offered.push(available);
  });
  return null;
}

/** The hook reads the open task, so it mounts once the session has opened it. */
function WhenSessionOpen(): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : <Probe />;
}

function mount() {
  return render(<WhenSessionOpen />, { wrapper: rig.Wrapper });
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function currentlyOffered(): boolean | undefined {
  return offered.at(-1);
}

/** The role the host's permission frame would set. */
function grantWriteAccess(): void {
  act(() => {
    __getOpenEpicRegistryForTests()
      .peek(EPIC_ID)
      ?.store.setState({ permissionRole: "editor" });
  });
}

describe("artifact search availability on a task read through the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    offered = [];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    vi.useRealTimers();
  });

  it("is offered while the root level holds artifacts and the role can write", async () => {
    rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
    mount();
    await settle(0);
    grantWriteAccess();
    await settle(0);

    expect(currentlyOffered()).toBe(true);
  });

  it("is not offered when the root level holds none", async () => {
    mount();
    await settle(0);
    grantWriteAccess();
    await settle(0);

    expect(currentlyOffered()).toBe(false);
  });

  it("is not offered while the root total is not stated yet", async () => {
    rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
    rig.lane.mode = "queued";
    mount();
    await settle(0);
    grantWriteAccess();
    await settle(0);

    expect(currentlyOffered()).toBe(false);

    await act(async () => {
      rig.lane.flush();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(currentlyOffered()).toBe(true);
  });

  it("stays offered, with no commit that withdraws it, across a reconnect in the same epoch", async () => {
    rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
    mount();
    await settle(0);
    grantWriteAccess();
    await settle(0);
    expect(currentlyOffered()).toBe(true);
    const commitsBefore = offered.length;

    await act(async () => {
      rig.lane.session.drop();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      rig.lane.session.connect();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settle(10_000);

    expect(offered.slice(commitsBefore)).not.toContain(false);
    expect(currentlyOffered()).toBe(true);
  });
});

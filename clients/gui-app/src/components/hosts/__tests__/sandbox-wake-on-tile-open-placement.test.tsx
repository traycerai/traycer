/**
 * The tile-open wake end to end through the real seam: `openTileWithNavigation`
 * into an existing pane (which mints the tile its own instance id), the real
 * open provenance, `<SandboxWakeOnTileOpen />`, the real wake and a capable
 * fake control plane. Only the directory row and the host binding are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";

const HOST_ID = "host-sbx-1";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  entry: null as RemoteHostDirectoryEntry | null,
}));

vi.mock("sonner", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mocks.entry,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));

import { SandboxWakeOnTileOpen } from "@/components/hosts/sandbox-wake-on-tile-open";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { markTileWakeSatisfied } from "@/lib/canvas/tile-open/tile-open-provenance";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";

/** The row's own tile ref: a fresh instance id per case, which the open replaces with the pane's. */
function rowFor(epicId: string): EpicNodeRef {
  return {
    id: `chat-${epicId}`,
    instanceId: `original-${epicId}`,
    type: "chat",
    name: "Wake placement chat",
    hostId: HOST_ID,
  };
}

/**
 * Opens a row into the active pane of a task that already has a tile, as the
 * given actor, and returns the id the canvas gave the placed tile. A press
 * that already woke the row has marked the row's own id before the open.
 */
function openRow(
  epicId: string,
  provenance: NestedFocusProvenance,
  satisfiedBefore: boolean,
): {
  readonly original: string;
  readonly placed: string;
  readonly tabId: string;
} {
  const row = rowFor(epicId);
  if (satisfiedBefore) markTileWakeSatisfied(row.instanceId);
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(epicId, epicId);
  canvas.openTileInTab(tabId, {
    id: `spec-${epicId}`,
    instanceId: `inst-spec-${epicId}`,
    type: "spec",
    name: "Plan",
    hostId: HOST_ID,
  });
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null;
  if (paneId === null) throw new Error("Expected the seeded pane");
  const target = openTileWithNavigation(
    {
      ...tileIntent(row, { tabId }, "explicit", "direct_ui"),
      placement: { kind: "tab", paneId, index: null },
    },
    (_epicId, _tabId, prepare) => prepare(),
    { ...MANUAL_TILE_OPEN, provenance },
  );
  const placed = target?.tileInstanceId;
  if (placed === undefined)
    throw new Error("Expected the open to place a tile");
  return { original: row.instanceId, placed, tabId };
}

/** The same row opened again on the same task, which lands on its open tile. */
function reopenRow(
  epicId: string,
  tabId: string,
  provenance: NestedFocusProvenance,
): string | undefined {
  return openTileWithNavigation(
    tileIntent(rowFor(epicId), { tabId }, "explicit", "direct_ui"),
    (_epicId, _tabId, prepare) => prepare(),
    { ...MANUAL_TILE_OPEN, provenance },
  )?.tileInstanceId;
}

function listOf(row: Partial<SandboxSummary>) {
  return () =>
    Promise.resolve({
      kind: "ok" as const,
      response: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            hostId: HOST_ID,
            capacityWaitSupported: true,
            ...row,
          }),
        ],
      },
    });
}

function mountWake(instanceId: string): { readonly rerender: () => void } {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <SandboxWakeOnTileOpen
        hostId={HOST_ID}
        instanceId={instanceId}
        gesture={null}
      />
    </QueryClientProvider>
  );
  const view = render(ui());
  return { rerender: () => view.rerender(ui()) };
}

async function settleWake(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const binding = createFakeSandboxBinding();
  binding.auth.supportsCapacityWait.mockReturnValue(true);
  binding.auth.listSandboxes
    .mockImplementationOnce(listOf({ state: "stopped" }))
    .mockImplementation(listOf({ state: "awake" }));
  mocks.binding = binding;
  const entry: RemoteHostDirectoryEntry = {
    ...sandboxHostEntry(HOST_ID, null),
    sandbox: {
      state: "stopped",
      frozen: false,
      profile: "agent",
      ownerTeamName: null,
      ownerTeamId: null,
    },
  };
  mocks.entry = entry;
  binding.directory.findById.mockImplementation((hostId) =>
    hostId === HOST_ID ? entry : null,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("a tile opened into an existing pane", () => {
  it("never wakes a second time once a press already satisfied the row it was opened from", async () => {
    const { original, placed } = openRow("epic-wake-satisfied", "user", true);
    expect(placed).not.toBe(original);
    mountWake(placed);
    await settleWake();

    expect(mocks.binding?.auth.listSandboxes).not.toHaveBeenCalled();
    expect(mocks.binding?.auth.runSandboxVerb).not.toHaveBeenCalled();
  });

  it("wakes through a capacity wait for a person's open", async () => {
    const { placed } = openRow("epic-wake-manual", "user", false);
    mountWake(placed);
    await settleWake();

    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      "sbx_1",
      "start",
      { gesture: null, waitForCapacity: true },
      expect.any(Number),
    );
  });

  it("starts a finite wake, with no capacity wait, for an automatic push", async () => {
    const { placed } = openRow("epic-wake-automatic", "automatic", false);
    mountWake(placed);
    await settleWake();

    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
      "sbx_1",
      "start",
      null,
      expect.any(Number),
    );
  });

  describe("after an automatic finite attempt on a mounted tile ends with the sandbox still resting", () => {
    async function endedResting(epicId: string) {
      const binding = mocks.binding;
      if (binding === null) throw new Error("Expected a binding");
      binding.auth.listSandboxes.mockReset();
      binding.auth.listSandboxes.mockImplementation(
        listOf({ state: "stopped" }),
      );
      // Every attempt on this sandbox ends at once, so none stays in flight
      // for the next one to join.
      binding.auth.runSandboxVerb.mockResolvedValue(
        refusal(502, "provider_failed"),
      );
      const { placed, tabId } = openRow(epicId, "automatic", false);
      const mounted = mountWake(placed);
      await settleWake();
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledExactlyOnceWith(
        "sbx_1",
        "start",
        null,
        expect.any(Number),
      );
      expect(binding.directory.refresh).toHaveBeenCalledTimes(1);
      return { binding, placed, tabId, mounted };
    }

    it("launches once, with the capacity-wait opt-in, when a person later opens the same tile", async () => {
      const { binding, placed, tabId } = await endedResting(
        "epic-wake-after-rest-reopen",
      );

      act(() => {
        expect(reopenRow("epic-wake-after-rest-reopen", tabId, "user")).toBe(
          placed,
        );
      });
      await settleWake();
      expect(binding.directory.refresh).toHaveBeenCalledTimes(2);

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
      expect(binding.auth.runSandboxVerb).toHaveBeenNthCalledWith(
        2,
        "sbx_1",
        "start",
        { gesture: null, waitForCapacity: true },
        expect.any(Number),
      );
    });

    it("never wakes again on a rerender or an idle directory change alone", async () => {
      const { binding, mounted } = await endedResting(
        "epic-wake-after-rest-idle",
      );

      const resting = mocks.entry;
      mounted.rerender();
      mocks.entry = sandboxHostEntry(HOST_ID, null);
      mounted.rerender();
      mocks.entry = resting;
      mounted.rerender();
      await settleWake();

      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });
  });
});

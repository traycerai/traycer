/**
 * A tab rename that does not commit, on a task read through the index lane:
 * whether it landed is read from the raw row pin of the tab's index session,
 * since the projection holds no artifact rows and a pin never carries this
 * device's writes in flight.
 */
import "@vitest/web-worker";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { useRenameCanvasTabCommit } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  SEAM_HOST,
  openLaneSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicRenameChat: () => ({ mutateAsync: vi.fn() }),
}));

const EPIC_ID = "epic-lane-writes";
const DEFAULT_TITLE = "New spec";

const HOST_REFUSED: WriteCommandOutcome = {
  ok: false,
  failure: {
    kind: "rejected",
    resolution: {
      kind: "rejected",
      code: "REFUSED",
      reason: "The host refused it",
      retryable: false,
    },
  },
};

const NO_TAB = getEpicSessionController().readTabSnapshot("none", "none");
const seams: LaneSeam[] = [];

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  for (const seam of seams.splice(0)) seam.dispose();
});

function tileOf(): EpicNodeRef {
  return {
    id: "t",
    instanceId: "inst-1",
    type: "spec",
    name: DEFAULT_TITLE,
    hostId: SEAM_HOST,
  };
}

function tabName(tabId: string): string | undefined {
  return useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
    "inst-1"
  ]?.name;
}

/** A rename of `t` to "Renamed" the host refuses, with the pin as given. */
async function refusedRename(pin: {
  readonly pending: boolean;
  readonly title: string;
}): Promise<{ readonly landed: boolean; readonly tabId: string }> {
  const seam = await openLaneSeam([
    entryOf("t", { kind: "spec", title: DEFAULT_TITLE }),
  ]);
  seams.push(seam);
  vi.spyOn(getEpicSessionController(), "readTabSnapshot").mockImplementation(
    () => ({
      ...NO_TAB,
      handle: seam.handle,
      artifactIndexSession: seam.records.session,
    }),
  );
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  canvas.openTileInTab(tabId, tileOf());
  const { result } = renderHook(
    () => useRenameCanvasTabCommit(EPIC_ID, tabId),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) =>
        createElement(
          EpicSessionContext.Provider,
          { value: seam.handle },
          children,
        ),
    },
  );

  const done = result.current(tileOf(), "Renamed", null);
  await vi.waitFor(() => expect(seam.requests).toHaveLength(1));
  // The rename's own admission holds the row pin, so it answers by now: a
  // pending pin is the lane reconnecting with its pin answers held back.
  const replaced = [entryOf("t", { kind: "spec", title: pin.title })];
  act(() => {
    if (pin.pending) {
      seam.records.reopenHoldingPins(replaced);
    } else {
      seam.records.lane.upsert(replaced);
      seam.records.settle();
    }
  });
  expect(
    readArtifactPin(seam.records.session, "t", "row").state === "live",
  ).toBe(!pin.pending);
  seam.requests[0].answer(HOST_REFUSED);
  const landed = await done;
  await act(async () => {
    await Promise.resolve();
  });
  return { landed, tabId };
}

describe("a tab rename the host did not take, on a task read through the index lane", () => {
  it("takes the title into the tab when the pin answers it live, and resolves true", async () => {
    const { landed, tabId } = await refusedRename({
      pending: false,
      title: "Renamed",
    });

    expect(landed).toBe(true);
    expect(tabName(tabId)).toBe("Renamed");
  });

  it("leaves the tab alone when the pin answers another title, and resolves false", async () => {
    const { landed, tabId } = await refusedRename({
      pending: false,
      title: "Peer",
    });

    expect(landed).toBe(false);
    expect(tabName(tabId)).toBe(DEFAULT_TITLE);
  });

  it("leaves the tab alone when the pin is pending, and resolves false", async () => {
    const { landed, tabId } = await refusedRename({
      pending: true,
      title: "Renamed",
    });

    expect(landed).toBe(false);
    expect(tabName(tabId)).toBe(DEFAULT_TITLE);
  });
});

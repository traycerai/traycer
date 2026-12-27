/**
 * What an artifact card keeps while the task's index is held, and what it
 * gives up once the task it heard it from no longer stands.
 */
import type { ReactElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));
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

const EPIC_ID = "epic-card-hold";
const TAB_ID = "tab-card-hold";

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
});

function card(): ReactElement {
  return (
    <TabHostContext.Provider value="host-1">
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId="doc"
        title="Captured label"
        change={null}
      />
    </TabHostContext.Provider>
  );
}

function renderCard(entries: readonly FakeIndexEntry[]): IndexLaneRig {
  const rig = createIndexLaneRig({
    epicId: EPIC_ID,
    tabId: TAB_ID,
    lane: true,
  });
  rig.lane.upsert(entries);
  render(card(), { wrapper: rig.Wrapper });
  return rig;
}

async function renderLiveCard(): Promise<IndexLaneRig> {
  const rig = renderCard([entryOf("doc", { title: "Pinned spec" })]);
  await screen.findByRole("button", { name: "Open Pinned spec" });
  return rig;
}

async function renderDeletedCard(): Promise<IndexLaneRig> {
  const rig = await renderLiveCard();
  act(() =>
    rig.lane.remove([{ ...markerOf("doc"), title: "Spec at deletion" }]),
  );
  await screen.findByText("Spec at deletion");
  return rig;
}

function strikethrough(): boolean {
  return document.querySelector(".line-through") !== null;
}

function openControl(): HTMLElement | null {
  return screen.queryByRole("button", { name: /^Open/ });
}

interface Hold {
  readonly name: string;
  readonly start: (rig: IndexLaneRig) => void;
  readonly end: (rig: IndexLaneRig) => void;
}

const HOLDS: readonly Hold[] = [
  {
    name: "an unconfirmed index",
    start: (rig) => rig.lane.setIndexConfirmed(false),
    end: (rig) => rig.lane.setIndexConfirmed(true),
  },
  {
    name: "a dropped subscription",
    start: (rig) => rig.lane.session.drop(),
    end: (rig) => rig.lane.session.connect(),
  },
];

describe("an artifact card while the task's index is held", () => {
  it.each(HOLDS)(
    "keeps a live card's title, with no strike and no Open, through $name",
    async (hold) => {
      const rig = await renderLiveCard();

      act(() => hold.start(rig));

      expect(screen.getByText("Pinned spec")).toBeTruthy();
      expect(strikethrough()).toBe(false);
      expect(openControl()).toBeNull();

      act(() => hold.end(rig));

      await screen.findByRole("button", { name: "Open Pinned spec" });
    },
  );

  it("offers Open again only once the index that stands again has answered", async () => {
    const rig = await renderLiveCard();
    act(() => rig.lane.session.drop());
    rig.lane.mode = "queued";

    act(() => rig.lane.session.connect());

    await waitFor(() =>
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).not.toBeNull(),
    );
    expect(screen.getByText("Pinned spec")).toBeTruthy();
    expect(openControl()).toBeNull();

    act(() => rig.lane.flush());

    await screen.findByRole("button", { name: "Open Pinned spec" });
  });

  it("offers no Open on an answer from before the hold, though the index stands again", async () => {
    const rig = await renderLiveCard();
    act(() => rig.lane.setIndexConfirmed(false));
    rig.lane.mode = "queued";
    const pinsSent = rig.lane.session.sentOfKind("pin").length;

    // A standing is not ordered before the answers of pins that moved.
    act(() =>
      rig.lane.session.deliver({
        kind: "standing",
        hasBinaryPayload: false,
        authorityEpoch: rig.lane.authorityEpoch,
        indexConfirmed: true,
      }),
    );

    await waitFor(() =>
      expect(rig.lane.session.sentOfKind("pin").length).toBeGreaterThan(
        pinsSent,
      ),
    );
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).not.toBeNull();
    expect(screen.getByText("Pinned spec")).toBeTruthy();
    expect(openControl()).toBeNull();

    act(() => rig.lane.flush());

    await screen.findByRole("button", { name: "Open Pinned spec" });
  });

  it.each(HOLDS)(
    "keeps a deleted card deleted, with no Open, through $name",
    async (hold) => {
      const rig = await renderDeletedCard();
      expect(strikethrough()).toBe(true);

      act(() => hold.start(rig));

      expect(screen.getByText("Spec at deletion")).toBeTruthy();
      expect(strikethrough()).toBe(true);
      expect(openControl()).toBeNull();
    },
  );

  it.each(HOLDS)(
    "keeps the live look of an artifact deleted during $name until the index stands again",
    async (hold) => {
      const rig = await renderLiveCard();
      act(() => hold.start(rig));

      act(() =>
        rig.lane.remove([{ ...markerOf("doc"), title: "Spec at deletion" }]),
      );

      expect(screen.getByText("Pinned spec")).toBeTruthy();
      expect(strikethrough()).toBe(false);
      expect(openControl()).toBeNull();

      act(() => hold.end(rig));

      await screen.findByText("Spec at deletion");
      expect(strikethrough()).toBe(true);
      expect(openControl()).toBeNull();
    },
  );
});

describe("an artifact card once its task's index no longer stands", () => {
  it("returns to the captured label when the lane moves to another epoch and the task is not re-served", async () => {
    const rig = await renderLiveCard();

    act(() => rig.lane.changeAuthorityEpoch("epoch-2"));

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(screen.queryByText("Pinned spec")).toBeNull();
    expect(strikethrough()).toBe(false);
    expect(openControl()).toBeNull();
  });

  it("returns to the captured label when access to the task is lost", async () => {
    await renderLiveCard();
    const { handle } = getEpicSessionController().readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    );
    if (handle === null) throw new Error("the task has not opened");

    act(() => handle.store.setState({ accessLost: true }));

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(screen.queryByText("Pinned spec")).toBeNull();
    expect(strikethrough()).toBe(false);
    expect(openControl()).toBeNull();
  });
});

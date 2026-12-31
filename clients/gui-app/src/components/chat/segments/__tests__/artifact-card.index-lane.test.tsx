/**
 * The artifact cards and change rows of a chat, where the task is read through
 * the index lane: the pin decides what they draw and whether they open.
 */
import type { ReactElement, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { useArtifactRowDisplay } from "@/components/chat/segments/use-artifact-row-display";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  InIndexLaneTask,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";

const opened = vi.hoisted(() => ({ intents: [] as TileOpenIntent[] }));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      opened.intents.push(intent);
      return null;
    },
  }),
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

function inTask(children: ReactNode): ReactElement {
  return (
    <InIndexLaneTask>
      <TabHostContext.Provider value="host-1">
        {children}
      </TabHostContext.Provider>
    </InIndexLaneTask>
  );
}

function Card(props: { artifactId: string }): ReactElement {
  return (
    <ArtifactCardSegment
      findUnitId={null}
      operation="update"
      artifactKind="spec"
      artifactId={props.artifactId}
      title="Captured label"
      change={null}
    />
  );
}

function Row(props: { artifactId: string }): ReactElement {
  const row = useArtifactRowDisplay({
    artifactId: props.artifactId,
    artifactKind: "spec",
    fallbackTitle: "Captured label",
    operation: "edit",
  });
  return (
    <button type="button" disabled={!row.canOpen} onClick={row.openArtifact}>
      {row.title}
    </button>
  );
}

function strikethrough(): boolean {
  return document.querySelector(".line-through") !== null;
}

beforeEach(() => {
  resetIndexLaneTask();
  opened.intents.length = 0;
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("an artifact card through the index lane", () => {
  it("draws a live pin's title and opens it", async () => {
    indexLaneWith([entryOf("doc", { title: "Pinned spec" })]);
    render(inTask(<Card artifactId="doc" />));

    fireEvent.click(
      await screen.findByRole("button", { name: "Open Pinned spec" }),
    );

    expect(opened.intents.map((intent) => intent.node)).toEqual([
      expect.objectContaining({ id: "doc", name: "Pinned spec" }),
    ]);
  });

  it("shows no deleted treatment and does not open while its pin has no answer yet", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Pinned spec" })]);
    await attachIndexLane(lane);
    lane.session.hold();
    render(inTask(<Card artifactId="doc" />));
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(strikethrough()).toBe(false);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("keeps the captured label with no deleted treatment for an id the lane does not know", async () => {
    const lane = indexLaneWith([]);
    render(inTask(<Card artifactId="never" />));
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(strikethrough()).toBe(false);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("shows the tombstone, with the title as it was, for a deleted artifact", async () => {
    const lane = indexLaneWith([]);
    lane.remove([{ ...markerOf("gone"), title: "Spec at deletion" }]);
    render(inTask(<Card artifactId="gone" />));

    expect(await screen.findByText("Spec at deletion")).toBeTruthy();
    expect(strikethrough()).toBe(true);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("keeps its last title while the pin waits again, but no longer opens", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Pinned spec" })]);
    render(inTask(<Card artifactId="doc" />));
    await screen.findByRole("button", { name: "Open Pinned spec" });

    onTheLane(() => lane.session.drop());

    expect(screen.getByText("Pinned spec")).toBeTruthy();
    expect(strikethrough()).toBe(false);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });
});

describe("an artifact change row through the index lane", () => {
  it("opens a live artifact, and is not openable while its pin waits", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Pinned spec" })]);
    render(inTask(<Row artifactId="doc" />));
    const row = await screen.findByRole("button", { name: "Pinned spec" });
    await waitFor(() => expect(row.hasAttribute("disabled")).toBe(false));
    fireEvent.click(row);
    expect(opened.intents).toHaveLength(1);

    act(() => lane.session.drop());

    expect(
      screen
        .getByRole("button", { name: "Pinned spec" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Pinned spec" }));
    expect(opened.intents).toHaveLength(1);
  });
});

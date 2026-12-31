import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { ArtifactFileViewer } from "@/lib/files/artifact-file-viewer";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type {
  ArtifactIndexSession,
  ArtifactPinOutcome,
} from "../artifact-index-session";
import { indexPinOf } from "../artifact-index-store";
import { pinnedFileViewer } from "../pinned-artifact";
import { useArtifactPinRequest } from "../use-artifact-pin-request";
import { useArtifactPins } from "../use-artifact-pins";
import type { ArtifactPinView } from "../use-artifact-pin";

const openedSessions: ArtifactIndexSession[] = [];

interface Opened {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the flushes the session scheduled, inside `act`. */
  settle(): void;
}

function openLane(): Opened {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([
    entryOf("doc", { title: "Design doc" }),
    entryOf("busy", { title: "Busy doc" }),
    entryOf("deck", { kind: "file", relativePath: "slides/deck.pptx" }),
    entryOf("blob", { kind: "file", relativePath: "files/blob.bin" }),
  ]);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-1",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => performance.now(),
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      act(() => {
        for (
          let task = tasks.shift();
          task !== undefined;
          task = tasks.shift()
        ) {
          task();
        }
      });
    },
  };
}

function pinned(opened: Opened): string[] {
  return opened.lane.session
    .sentOfKind("pin")
    .flatMap((frame) => frame.pins.map((pin) => pin.artifactId));
}

function unpinned(opened: Opened): string[] {
  return opened.lane.session
    .sentOfKind("unpin")
    .flatMap((frame) => frame.artifactIds);
}

afterEach(() => {
  cleanup();
  for (const session of openedSessions.splice(0)) session.dispose();
});

describe("useArtifactPins", () => {
  const maps: ReadonlyMap<string, ArtifactPinView>[] = [];

  function PinsProbe({
    session,
    ids,
  }: {
    session: ArtifactIndexSession;
    ids: readonly string[];
  }): ReactElement {
    maps.push(useArtifactPins(session, ids, "row"));
    return <p>probe</p>;
  }

  beforeEach(() => {
    maps.length = 0;
  });

  it("holds one wire pin per distinct id and answers each", () => {
    const opened = openLane();
    render(<PinsProbe session={opened.session} ids={["doc", "doc", "busy"]} />);
    opened.settle();

    expect(pinned(opened)).toEqual(["doc", "busy"]);
    expect(maps.at(-1)?.get("doc")).toMatchObject({ state: "live" });
    expect(maps.at(-1)?.get("busy")).toMatchObject({ state: "live" });
  });

  it("releases an id that leaves the list, and every id on unmount", () => {
    const opened = openLane();
    const view = render(
      <PinsProbe session={opened.session} ids={["doc", "busy"]} />,
    );
    opened.settle();

    view.rerender(<PinsProbe session={opened.session} ids={["doc"]} />);
    opened.settle();
    expect(unpinned(opened)).toEqual(["busy"]);

    view.unmount();
    opened.settle();
    expect(unpinned(opened)).toEqual(["busy", "doc"]);
  });

  it("hands back the same map when an unrelated pin changes the store, so nothing re-renders", () => {
    const opened = openLane();
    render(<PinsProbe session={opened.session} ids={["doc"]} />);
    opened.settle();
    const before = maps.at(-1);
    const renders = maps.length;

    act(() => {
      opened.session.acquirePin("busy", "row");
    });
    opened.settle();

    expect(indexPinOf(opened.session.store.getState(), "busy")).not.toBeNull();
    expect(maps).toHaveLength(renders);
    expect(maps.at(-1)).toBe(before);
  });
});

describe("useArtifactPinRequest", () => {
  let request: ((id: string) => Promise<ArtifactPinOutcome>) | null = null;

  function RequestProbe({
    session,
    scope,
  }: {
    session: ArtifactIndexSession;
    scope: object;
  }): ReactElement {
    request = useArtifactPinRequest(session, scope);
    return <p>probe</p>;
  }

  function ask(id: string): Promise<ArtifactPinOutcome> {
    if (request === null) throw new Error("probe not rendered");
    return request(id);
  }

  it("cancels the older request when a newer one starts", async () => {
    const opened = openLane();
    render(<RequestProbe session={opened.session} scope={opened.session} />);

    const older = ask("doc");
    const newer = ask("busy");
    opened.settle();

    await expect(older).resolves.toEqual({ state: "cancelled" });
    await expect(newer).resolves.toMatchObject({ state: "live" });
  });

  it("aborts the request in flight when the caller unmounts", async () => {
    const opened = openLane();
    const view = render(
      <RequestProbe session={opened.session} scope={opened.session} />,
    );

    const inFlight = ask("doc");
    view.unmount();
    opened.settle();

    await expect(inFlight).resolves.toEqual({ state: "cancelled" });
    expect(pinned(opened)).toEqual([]);
  });

  it("releases the pin and cancels the request when its scope changes, without waiting for an answer", async () => {
    const opened = openLane();
    opened.lane.mode = "queued";
    const view = render(
      <RequestProbe session={opened.session} scope={{ page: 1 }} />,
    );

    const inFlight = ask("doc");
    opened.settle();
    expect(pinned(opened)).toEqual(["doc"]);

    view.rerender(
      <RequestProbe session={opened.session} scope={{ page: 2 }} />,
    );
    opened.settle();

    await expect(inFlight).resolves.toEqual({ state: "cancelled" });
    // Released before the computer answered anything.
    expect(unpinned(opened)).toEqual(["doc"]);
    act(() => opened.lane.flush());
    expect(opened.lane.session.connection?.pins.has("doc")).toBe(false);
  });

  it("keeps the request while its scope is unchanged, and releases the pin only once it has answered", async () => {
    const opened = openLane();
    opened.lane.mode = "queued";
    const scope = { page: 1 };
    const view = render(
      <RequestProbe session={opened.session} scope={scope} />,
    );

    const inFlight = ask("doc");
    opened.settle();
    view.rerender(<RequestProbe session={opened.session} scope={scope} />);
    opened.settle();
    // Nothing has answered, and an unchanged scope let nothing go.
    expect(unpinned(opened)).toEqual([]);

    act(() => opened.lane.flush());
    opened.settle();

    await expect(inFlight).resolves.toMatchObject({ state: "live" });
    // The answered request is released, as a pin held only for the action.
    opened.settle();
    expect(unpinned(opened)).toEqual(["doc"]);
  });
});

const PPTX_MEDIA_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** `deck.bin`, whose name says nothing and whose object is a presentation. */
function binaryDeck(content: FakeIndexEntry["content"]): FakeIndexEntry {
  return {
    ...entryOf("bin", { kind: "file", relativePath: "files/deck.bin" }),
    content,
  };
}

const DECK_OBJECT: FakeIndexEntry["content"] = {
  refs: "object",
  object: {
    sha256: "b".repeat(64),
    byteLength: 12,
    mediaType: PPTX_MEDIA_TYPE,
    status: "published",
  },
};

describe("pinnedFileViewer", () => {
  it("draws from the name at row grade, and puts no content pin on the wire", () => {
    const opened = openLane();
    opened.session.acquirePin("deck", "row");
    opened.session.acquirePin("blob", "row");
    opened.settle();

    expect(
      pinnedFileViewer(indexPinOf(opened.session.store.getState(), "deck")),
    ).toBe("pptx");
    expect(
      pinnedFileViewer(indexPinOf(opened.session.store.getState(), "blob")),
    ).toBeNull();
    expect(
      opened.lane.session
        .sentOfKind("pin")
        .flatMap((frame) => frame.pins.map((pin) => pin.grade)),
    ).toEqual(["row", "row"]);
  });

  it("reads the object's media type once a holder keeps the pin at content grade with confirmed coverage", () => {
    const opened = openLane();
    opened.session.acquirePin("blob", "row");
    opened.session.acquirePin("blob", "content");
    opened.settle();

    expect(
      pinnedFileViewer(indexPinOf(opened.session.store.getState(), "blob")),
    ).toBe("text");
  });

  it("keeps the presentation viewer a content answer gave after a later answer has no content, and while the pin waits again", () => {
    const opened = openLane();
    opened.lane.upsert([binaryDeck(DECK_OBJECT)]);
    opened.session.acquirePin("bin", "row");
    opened.session.acquirePin("bin", "content");
    opened.settle();
    const viewer = (): ArtifactFileViewer | null =>
      pinnedFileViewer(indexPinOf(opened.session.store.getState(), "bin"));
    expect(viewer()).toBe("pptx");

    opened.lane.upsert([binaryDeck(null)]);
    opened.settle();
    expect(viewer()).toBe("pptx");

    act(() => opened.lane.session.drop());
    expect(viewer()).toBe("pptx");
  });

  it("draws a file named by its bytes as the plain file glyph while no content answer has been held", () => {
    const opened = openLane();
    opened.lane.upsert([binaryDeck(DECK_OBJECT)]);
    opened.session.acquirePin("bin", "row");
    opened.settle();

    expect(
      pinnedFileViewer(indexPinOf(opened.session.store.getState(), "bin")),
    ).toBeNull();
  });
});

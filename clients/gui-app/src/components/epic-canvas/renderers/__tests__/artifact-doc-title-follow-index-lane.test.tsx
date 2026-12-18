/**
 * The H1 title follow on a task read through the index lane: the projection
 * holds no artifact rows, so the follow reads the tile's row pin with this
 * device's writes in flight drawn over it. Driven through the real hook over
 * the real lane seam and a real Tiptap editor.
 */
import "@vitest/web-worker";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  COMMITTED_AT_SEAM,
  SEAM_HOST,
  openLaneSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";

const EPIC_ID = "epic-lane-writes";
const DEFAULT_TITLE = "New spec";

const seams: LaneSeam[] = [];
const editors: Editor[] = [];

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const editor of editors.splice(0)) editor.destroy();
  for (const seam of seams.splice(0)) seam.dispose();
});

function specEntry(
  title: string,
  createdManually: boolean,
  kind: "spec" | "ticket",
): FakeIndexEntry {
  const entry = entryOf("t", { kind, title });
  return { ...entry, artifact: { ...entry.artifact, createdManually } };
}

/** The tile of artifact `t` with its row pin held, as the open tile does. */
async function openFollow(
  entry: FakeIndexEntry,
): Promise<{ readonly seam: LaneSeam; readonly editor: Editor }> {
  const seam = await openLaneSeam([entry]);
  seams.push(seam);
  seam.records.pin("t");
  const editor = new Editor({ extensions: [StarterKit], content: "" });
  editors.push(editor);
  renderHook(
    () =>
      useArtifactDocTitleFollow({
        editor,
        epicId: EPIC_ID,
        node: {
          id: "t",
          instanceId: "inst-1",
          type: "spec",
          name: DEFAULT_TITLE,
          hostId: SEAM_HOST,
        },
        viewTabId: "tab-1",
        editable: true,
        serverReady: true,
        isServerReady: () => true,
        subscribeReadiness: () => () => undefined,
      }),
    {
      wrapper: ({ children }: { readonly children: ReactNode }) =>
        createElement(
          EpicSessionContext.Provider,
          { value: seam.handle },
          createElement(
            ArtifactIndexSessionContext.Provider,
            { value: seam.records.session },
            children,
          ),
        ),
    },
  );
  return { seam, editor };
}

/** The heading is typed and the 800 ms debounce runs out. */
async function typeHeading(editor: Editor, title: string): Promise<void> {
  vi.useFakeTimers();
  act(() => {
    editor.commands.setContent(`<h1>${title}</h1>`, { emitUpdate: true });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(801);
  });
  vi.useRealTimers();
}

async function sentCount(seam: LaneSeam, count: number): Promise<void> {
  await vi.waitFor(() => expect(seam.requests).toHaveLength(count));
}

async function committed(seam: LaneSeam, index: number): Promise<void> {
  const request = seam.requests[index];
  request.answer(COMMITTED_AT_SEAM);
  await vi.waitFor(() =>
    expect(seam.commandOf(request.commandId).state).toBe("committed"),
  );
}

async function nothingSent(seam: LaneSeam): Promise<void> {
  await seam.worker.settle();
  await seam.worker.settle();
  expect(seam.enqueued).toEqual([]);
  expect(seam.requests).toEqual([]);
}

function renameOf(title: string) {
  return { kind: "rename-artifact", artifactId: "t", title };
}

describe("the title follow of a hand-created artifact read through the index lane", () => {
  it.each([[DEFAULT_TITLE], [""]])(
    "renames it from its leading heading once, with the projection empty, while its title is %j",
    async (title) => {
      const { seam, editor } = await openFollow(specEntry(title, true, "spec"));
      expect(seam.handle.store.getState().artifacts.byId).toEqual({});

      await typeHeading(editor, "Hello");

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
    },
  );

  it("renames again after its own rename committed, while the pin still answers the old title", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    await typeHeading(editor, "Hello");
    await sentCount(seam, 1);
    await committed(seam, 0);
    const pin = readArtifactPin(seam.records.session, "t", "row");
    expect(pin.state === "live" && pin.row.artifact.title).toBe(DEFAULT_TITLE);

    await typeHeading(editor, "Hello world");

    await sentCount(seam, 2);
    expect(seam.requests[1].intent).toMatchObject(renameOf("Hello world"));
  });

  it("renames again after the pin has answered its own rename", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    await typeHeading(editor, "Hello");
    await sentCount(seam, 1);
    await committed(seam, 0);
    act(() => {
      seam.records.lane.upsert([specEntry("Hello", true, "spec")]);
      seam.records.settle();
    });
    const pin = readArtifactPin(seam.records.session, "t", "row");
    expect(pin.state === "live" && pin.row.artifact.title).toBe("Hello");

    await typeHeading(editor, "Hello world");

    await sentCount(seam, 2);
    expect(seam.requests[1].intent).toMatchObject(renameOf("Hello world"));
  });

  it("renames a third time from the title the pin answered, while the second rename is committed and not yet answered", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    await typeHeading(editor, "A");
    await sentCount(seam, 1);
    await committed(seam, 0);
    // The echo of "A" reaches the pin before "AB" is typed.
    act(() => {
      seam.records.lane.upsert([specEntry("A", true, "spec")]);
      seam.records.settle();
    });
    await typeHeading(editor, "AB");
    await sentCount(seam, 2);
    await committed(seam, 1);
    // "AB" is committed and the pin has not answered it: it still reads "A",
    // neither the default title nor the last title the follow asked for.
    const pin = readArtifactPin(seam.records.session, "t", "row");
    expect(pin.state === "live" && pin.row.artifact.title).toBe("A");

    await typeHeading(editor, "ABC");

    await sentCount(seam, 3);
    expect(seam.requests[2].intent).toMatchObject(renameOf("ABC"));
  });

  it("renames a fourth time once the pin showed the second rename's title while the third was pending, and the third is committed", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    await typeHeading(editor, "A");
    await sentCount(seam, 1);
    await committed(seam, 0);
    act(() => {
      seam.records.lane.upsert([specEntry("A", true, "spec")]);
      seam.records.settle();
    });
    await typeHeading(editor, "AB");
    await sentCount(seam, 2);
    await committed(seam, 1);
    // "ABC" is stamped while the pin still reads "A".
    await typeHeading(editor, "ABC");
    await sentCount(seam, 3);
    // The pin shows "AB" while "ABC" is unanswered, then "ABC" commits.
    act(() => {
      seam.records.lane.upsert([specEntry("AB", true, "spec")]);
      seam.records.settle();
    });
    await committed(seam, 2);
    const pin = readArtifactPin(seam.records.session, "t", "row");
    expect(pin.state === "live" && pin.row.artifact.title).toBe("AB");

    await typeHeading(editor, "ABCD");

    await sentCount(seam, 4);
    expect(seam.requests[3].intent).toMatchObject(renameOf("ABCD"));
  });

  it("sends nothing when a peer renames it inside the debounce window", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    vi.useFakeTimers();
    act(() => {
      editor.commands.setContent("<h1>Hello</h1>", { emitUpdate: true });
    });
    act(() => {
      seam.records.lane.upsert([specEntry("Peer", true, "spec")]);
      seam.records.settle();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(801);
    });
    vi.useRealTimers();

    await nothingSent(seam);
  });

  it("follows nothing over a rename of this device's own in flight from elsewhere", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    await seam.handle.store.getState().enqueueWriteCommand({
      kind: "rename-artifact",
      artifactId: "t",
      title: "Mine",
    });
    await sentCount(seam, 1);

    await typeHeading(editor, "Hello");
    await seam.worker.settle();
    expect(seam.requests).toHaveLength(1);
    await committed(seam, 0);
    await seam.worker.settle();
    await seam.worker.settle();

    expect(seam.requests).toHaveLength(1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Mine"));
  });

  it.each([
    ["is not hand-created", specEntry(DEFAULT_TITLE, false, "spec")],
    [
      "is another kind than the tile's",
      specEntry(DEFAULT_TITLE, true, "ticket"),
    ],
  ])("sends nothing when the artifact %s", async (_why, entry) => {
    const { seam, editor } = await openFollow(entry);

    await typeHeading(editor, "Hello");

    await nothingSent(seam);
  });

  it("sends nothing when the pin turns deleted inside the debounce window", async () => {
    const { seam, editor } = await openFollow(
      specEntry(DEFAULT_TITLE, true, "spec"),
    );
    vi.useFakeTimers();
    act(() => {
      editor.commands.setContent("<h1>Hello</h1>", { emitUpdate: true });
    });
    act(() => {
      seam.records.lane.remove([markerOf("t")]);
      seam.records.settle();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(801);
    });
    vi.useRealTimers();

    await nothingSent(seam);
  });
});

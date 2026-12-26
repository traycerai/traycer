/**
 * The H1 title follow on a task read through the index lane: the projection
 * holds no artifact rows, so the follow reads the tile's row pin with this
 * device's writes in flight drawn over it. Driven through the real hook over
 * the real lane seam and a real Tiptap editor.
 */
import "@vitest/web-worker";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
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
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { drawnIndexArtifact } from "@/stores/epics/artifact-index/index-write-overlay";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import {
  COMMITTED_AT_SEAM,
  SEAM_HOST,
  openLaneSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "../use-collab-tile-editor";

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

/** The projection's row of `t`: a hand-created spec titled `title`, made at `createdAt`. */
function seedProjection(
  seam: LaneSeam,
  createdAt: number,
  title: string,
): void {
  seam.handle.store.setState({
    artifacts: {
      byId: {
        t: {
          id: "t",
          kind: "spec",
          title,
          folderName: "t",
          parentId: null,
          artifactRoomId: null,
          createdAt,
          updatedAt: createdAt,
          status: null,
          createdManually: true,
        },
      },
      allIds: ["t"],
    },
  });
}

/** What the follow asks of the host's readiness, which a case may hold back. */
interface Readiness {
  ready: boolean;
  readonly listeners: (() => void)[];
}

/** A readiness subscription that is the same function on every render, as the app's is. */
function subscribeTo(
  readiness: Readiness,
): (listener: () => void) => () => void {
  return (listener) => {
    readiness.listeners.push(listener);
    return () => undefined;
  };
}

/** What the follow hook is mounted with, which a case changes between runs. */
interface FollowMount {
  readonly editor: Editor;
  /** The index session the tile's context holds; `null` is the projection. */
  readonly session: { current: ArtifactIndexSession | null };
  /** Restarts the follow's effect, as its dependencies change. */
  setEditable(editable: boolean): void;
  /** Redraws the tile with the context as `session` now holds it. */
  redraw(): void;
  /** Closes the tile. */
  unmount(): void;
}

/** The tile's contexts: the task's session and the index session it reads. */
function contexts(
  seam: LaneSeam,
  session: ArtifactIndexSession | null,
  children: ReactNode,
): ReactNode {
  return createElement(
    EpicSessionContext.Provider,
    { value: seam.handle },
    createElement(
      ArtifactIndexSessionContext.Provider,
      { value: session },
      children,
    ),
  );
}

/**
 * The session ends its writes and the run restarts on `session`, as the app's
 * change of record mode does: a run owing a rename carries it, and the next
 * takes it when it reads the task the same way.
 */
function handOff(
  seam: LaneSeam,
  mount: FollowMount,
  session: ArtifactIndexSession | null,
): void {
  seam.handle.store.setState({ writeSessionEnded: true });
  act(() => mount.setEditable(false));
  seam.handle.store.setState({ writeSessionEnded: false });
  act(() => {
    mount.session.current = session;
    mount.setEditable(true);
  });
}

/** The follow hook over `seam`, with the row pin of `t` not yet held. */
function mountFollow(
  seam: LaneSeam,
  readiness: Readiness,
  content: string,
): FollowMount {
  const editor = new Editor({ extensions: [StarterKit], content });
  editors.push(editor);
  const session: { current: ArtifactIndexSession | null } = {
    current: seam.records.session,
  };
  const subscribeReadiness = subscribeTo(readiness);
  const view = renderHook(
    ({ editable }: { readonly editable: boolean }) =>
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
        editable,
        serverReady: true,
        isServerReady: () => readiness.ready,
        subscribeReadiness,
      }),
    {
      initialProps: { editable: true },
      wrapper: ({ children }: { readonly children: ReactNode }) =>
        contexts(seam, session.current, children),
    },
  );
  return {
    editor,
    session,
    setEditable: (editable) => view.rerender({ editable }),
    redraw: () => view.rerender({ editable: true }),
    unmount: () => view.unmount(),
  };
}

/** The tile of artifact `t` with its row pin held, as the open tile does. */
async function openFollow(entry: FakeIndexEntry): Promise<{
  readonly seam: LaneSeam;
  readonly editor: Editor;
  readonly mount: FollowMount;
}> {
  const seam = await openLaneSeam([entry]);
  seams.push(seam);
  seam.records.pin("t");
  const mount = mountFollow(seam, { ready: true, listeners: [] }, "");
  return { seam, editor: mount.editor, mount };
}

/** The body is set to `html` and the 800 ms debounce runs out. */
async function typeContent(editor: Editor, html: string): Promise<void> {
  vi.useFakeTimers();
  act(() => {
    editor.commands.setContent(html, { emitUpdate: true });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(801);
  });
  vi.useRealTimers();
}

/** The heading is typed and the 800 ms debounce runs out. */
async function typeHeading(editor: Editor, title: string): Promise<void> {
  await typeContent(editor, `<h1>${title}</h1>`);
}

/** What a case does with a faked clock while it types: edits and waits. */
interface TypingClock {
  type(html: string): void;
  wait(ms: number): Promise<void>;
}

/** Runs `script` over a faked clock, so edits and debounce timers pass as it says. */
async function typing(
  editor: Editor,
  script: (clock: TypingClock) => Promise<void>,
): Promise<void> {
  vi.useFakeTimers();
  try {
    await script({
      type: (html) => {
        act(() => {
          editor.commands.setContent(html, { emitUpdate: true });
        });
      },
      wait: async (ms) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      },
    });
  } finally {
    vi.useRealTimers();
  }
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

  describe("a heading typed on one artifact, and a replacement under the same id and kind", () => {
    /** The same id and kind as `specEntry`, made later: another incarnation. */
    function replacement(): FakeIndexEntry {
      const entry = entryOf("t", {
        kind: "spec",
        title: DEFAULT_TITLE,
        createdAt: 2,
      });
      return {
        ...entry,
        artifact: { ...entry.artifact, createdManually: true },
      };
    }

    function deliver(seam: LaneSeam, entry: FakeIndexEntry): void {
      act(() => {
        seam.records.lane.upsert([entry]);
        seam.records.settle();
      });
    }

    it.each([[true], [false]])(
      "renames it from the heading typed before the debounce, when it was replaced meanwhile: %j",
      async (replaced) => {
        const { seam, editor } = await openFollow(
          specEntry(DEFAULT_TITLE, true, "spec"),
        );
        vi.useFakeTimers();
        act(() => {
          editor.commands.setContent("<h1>Hello</h1>", { emitUpdate: true });
        });
        if (replaced) deliver(seam, replacement());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(801);
        });
        vi.useRealTimers();

        if (replaced) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      },
    );

    it.each([[true], [false]])(
      "renames it from a heading typed after the run started with no answer, and deferred until the host is ready, when it was replaced meanwhile: %j",
      async (replaced) => {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        const readiness: Readiness = { ready: false, listeners: [] };
        // The pin has no answer when the follow starts, and the host is not ready.
        const { editor } = mountFollow(seam, readiness, "");
        act(() => {
          seam.records.pin("t");
        });
        const pin = readArtifactPin(seam.records.session, "t", "row");
        expect(pin.state).toBe("live");

        await typeHeading(editor, "Hello");
        if (replaced) deliver(seam, replacement());
        act(() => {
          readiness.ready = true;
          for (const listener of readiness.listeners) listener();
        });

        if (replaced) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      },
    );

    it.each([
      ["the original", false],
      ["a replacement", true],
    ])(
      "leaves a heading typed before any answer named the artifact in the body, and follows nothing from it, once %s answers",
      async (_label, replaced) => {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        const readiness: Readiness = { ready: false, listeners: [] };
        const { editor } = mountFollow(seam, readiness, "");
        await typeHeading(editor, "Hello");

        if (replaced) deliver(seam, replacement());
        act(() => {
          seam.records.pin("t");
        });
        act(() => {
          readiness.ready = true;
          for (const listener of readiness.listeners) listener();
        });
        await nothingSent(seam);

        if (!replaced) {
          await typeHeading(editor, "Hello world");
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(
            renameOf("Hello world"),
          );
        }
      },
    );

    it.each([[true], [false]])(
      "keeps the artifact an earlier run bound to across a restart of the follow, when it was replaced meanwhile: %j",
      async (replaced) => {
        const { seam, editor, mount } = await openFollow(
          specEntry(DEFAULT_TITLE, true, "spec"),
        );
        act(() => mount.setEditable(false));
        if (replaced) deliver(seam, replacement());
        act(() => mount.setEditable(true));

        await typeHeading(editor, "Hello");

        if (replaced) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      },
    );

    it.each([[1], [2]])(
      "compares a projected row with the artifact the lane run bound to, once the tile reads the projection: created at %d",
      async (createdAt) => {
        const { seam, editor, mount } = await openFollow(
          specEntry(DEFAULT_TITLE, true, "spec"),
        );
        seam.handle.store.setState({
          artifacts: {
            byId: {
              t: {
                id: "t",
                kind: "spec",
                title: DEFAULT_TITLE,
                folderName: "t",
                parentId: null,
                artifactRoomId: null,
                createdAt,
                updatedAt: createdAt,
                status: null,
                createdManually: true,
              },
            },
            allIds: ["t"],
          },
        });
        act(() => {
          mount.session.current = null;
          mount.redraw();
        });

        await typeHeading(editor, "Hello");

        if (createdAt === 2) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      },
    );

    function readyHost(readiness: Readiness): void {
      act(() => {
        readiness.ready = true;
        for (const listener of readiness.listeners) listener();
      });
    }

    it.each([[1], [2]])(
      "drops a heading owed on the projection when the task is read through the lane, whichever artifact the pin answers (created at %d), and follows the next edit",
      async (createdAt) => {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        const readiness: Readiness = { ready: false, listeners: [] };
        const mount = mountFollow(seam, readiness, "");
        seedProjection(seam, 1, DEFAULT_TITLE);
        act(() => {
          mount.session.current = null;
          mount.redraw();
        });
        await typeHeading(mount.editor, "Hello");

        handOff(seam, mount, seam.records.session);
        if (createdAt === 2) deliver(seam, replacement());
        act(() => {
          seam.records.pin("t");
        });
        readyHost(readiness);
        await nothingSent(seam);

        if (createdAt === 1) {
          await typeHeading(mount.editor, "Hello world");
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(
            renameOf("Hello world"),
          );
        }
      },
    );

    it("sends nothing of a heading pending on the projection when a replacement row is read through the lane", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      const readiness: Readiness = { ready: true, listeners: [] };
      const mount = mountFollow(seam, readiness, "");
      seedProjection(seam, 1, DEFAULT_TITLE);
      act(() => {
        mount.session.current = null;
        mount.redraw();
      });
      vi.useFakeTimers();
      act(() => {
        mount.editor.commands.setContent("<h1>Hello</h1>", {
          emitUpdate: true,
        });
      });
      // The row becomes another one before the debounce, and the heading is cleared.
      seedProjection(seam, 2, DEFAULT_TITLE);
      act(() => {
        mount.editor.commands.setContent("<p>below</p>", { emitUpdate: true });
      });
      handOff(seam, mount, seam.records.session);
      vi.useRealTimers();
      deliver(seam, replacement());
      act(() => {
        seam.records.pin("t");
      });
      readyHost(readiness);

      await nothingSent(seam);
    });

    it("sends the heading deferred on the lane to the next run on the lane: the same record mode keeps it", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      seam.records.pin("t");
      const readiness: Readiness = { ready: false, listeners: [] };
      const mount = mountFollow(seam, readiness, "");
      await typeHeading(mount.editor, "Hello");

      handOff(seam, mount, seam.records.session);
      readyHost(readiness);

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
    });

    it("sends nothing of a heading pending on the lane once the task is read through the projection, and follows the next edit there", async () => {
      const { seam, editor, mount } = await openFollow(
        specEntry(DEFAULT_TITLE, true, "spec"),
      );
      vi.useFakeTimers();
      act(() => {
        editor.commands.setContent("<h1>Hello</h1>", { emitUpdate: true });
      });
      seedProjection(seam, 1, DEFAULT_TITLE);
      act(() => {
        mount.session.current = null;
        mount.redraw();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(801);
      });
      vi.useRealTimers();
      await nothingSent(seam);

      await typeHeading(editor, "Hello world");

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Hello world"));
    });

    it("follows nothing typed on the lane when its first pin answer is a replacement of the artifact the tile followed on the projection", async () => {
      const seam = await openLaneSeam([replacement()]);
      seams.push(seam);
      const readiness: Readiness = { ready: false, listeners: [] };
      const mount = mountFollow(seam, readiness, "");
      seedProjection(seam, 1, DEFAULT_TITLE);
      act(() => {
        mount.session.current = null;
        mount.redraw();
      });
      act(() => {
        mount.session.current = seam.records.session;
        mount.redraw();
      });
      act(() => {
        seam.records.pin("t");
      });
      await typeHeading(mount.editor, "Hello");
      act(() => {
        readiness.ready = true;
        for (const listener of readiness.listeners) listener();
      });

      await nothingSent(seam);
    });

    it.each([
      ["the lane", true],
      ["the projection", false],
    ])(
      "revives nothing a run owed on %s through a round trip of record modes while the tile is not editable",
      async (_label, startOnLane) => {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        seam.records.pin("t");
        const mount = mountFollow(seam, { ready: true, listeners: [] }, "");
        seedProjection(seam, 1, DEFAULT_TITLE);
        const start = startOnLane ? seam.records.session : null;
        const other = startOnLane ? null : seam.records.session;
        act(() => {
          mount.session.current = start;
          mount.redraw();
        });

        await typing(mount.editor, async (clock) => {
          clock.type("<h1>Hello</h1>");
          seam.handle.store.setState({ writeSessionEnded: true });
          act(() => {
            mount.session.current = other;
            mount.setEditable(false);
          });
          act(() => {
            mount.session.current = start;
            mount.setEditable(false);
          });
          seam.handle.store.setState({ writeSessionEnded: false });
          act(() => mount.setEditable(true));
          await clock.wait(801);
        });

        await nothingSent(seam);
      },
    );

    it("follows no heading on a row with an explicit title when the task changes record mode", async () => {
      const seam = await openLaneSeam([specEntry("Foo", true, "spec")]);
      seams.push(seam);
      const readiness: Readiness = { ready: false, listeners: [] };
      const mount = mountFollow(seam, readiness, "");
      seedProjection(seam, 1, "Foo");
      act(() => {
        mount.session.current = null;
        mount.redraw();
      });
      await typeHeading(mount.editor, "Hello");

      handOff(seam, mount, seam.records.session);
      act(() => {
        seam.records.pin("t");
      });
      readyHost(readiness);
      await typeHeading(mount.editor, "Hello world");

      await nothingSent(seam);
    });

    it("leaves a body-only edit alone while the heading stays what was typed before any answer, and follows the first heading that changes", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      const readiness: Readiness = { ready: false, listeners: [] };
      const { editor } = mountFollow(seam, readiness, "");
      await typeHeading(editor, "Hello");
      deliver(seam, replacement());
      act(() => {
        seam.records.pin("t");
      });
      act(() => {
        readiness.ready = true;
        for (const listener of readiness.listeners) listener();
      });
      await nothingSent(seam);

      await typeContent(editor, "<h1>Hello</h1><p>below</p>");
      await nothingSent(seam);

      await typeContent(editor, "<h1>Hello world</h1><p>below</p>");
      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Hello world"));
    });
  });

  describe("a body installed in place under the same id", () => {
    function heading(value: string): Y.XmlElement {
      const block = new Y.XmlElement("heading");
      block.setAttribute("level", 1 as never);
      block.insert(0, [new Y.XmlText(value)]);
      return block;
    }

    function body(value: string) {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      fragment.insert(0, [heading(value)]);
      return { doc, fragment, awareness: new Awareness(doc) };
    }

    interface CollabFollow {
      readonly editor: Editor;
      readonly handoff: EditorHandoff;
      readonly unmount: () => void;
      readonly doc: Y.Doc;
    }

    /** The collab editor over a body headed `text`, with the follow mounted on it over `seam`. */
    async function mountCollab(
      seam: LaneSeam,
      readiness: Readiness,
      text: string,
    ): Promise<CollabFollow> {
      const first = body(text);
      const registration: { current: EditorHandoff | null } = {
        current: null,
      };
      const subscribeReadiness = subscribeTo(readiness);
      const hook = renderHook(
        () => {
          const editor = useCollabTileEditor({
            ...first,
            user: { name: "Synthetic", color: "#112233" },
            editable: true,
            onCommentShortcut: null,
            anchorScope: null,
            placeholderText: "Write",
            titlePlaceholderText: "Title",
            registerHandoff: (handoff) => {
              registration.current = handoff;
              return () => {
                registration.current = null;
              };
            },
          });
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
            isServerReady: () => readiness.ready,
            subscribeReadiness,
          });
          return editor;
        },
        {
          wrapper: ({ children }: { readonly children: ReactNode }) =>
            contexts(seam, seam.records.session, children),
        },
      );
      await waitFor(() => expect(hook.result.current).not.toBeNull());
      const editor = hook.result.current;
      if (editor === null || registration.current === null)
        throw new Error("Missing handoff");
      editors.push(editor);
      return {
        editor,
        handoff: registration.current,
        unmount: hook.unmount,
        doc: first.doc,
      };
    }

    /** The collab editor over body `Alpha`, with the pin bound to the original. */
    async function openCollabFollow(): Promise<{
      readonly seam: LaneSeam;
      readonly editor: Editor;
      readonly handoff: EditorHandoff;
      readonly docs: Y.Doc[];
    }> {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      seam.records.pin("t");
      const collab = await mountCollab(
        seam,
        { ready: true, listeners: [] },
        "Alpha",
      );
      return {
        seam,
        editor: collab.editor,
        handoff: collab.handoff,
        docs: [collab.doc],
      };
    }

    /** Installs a new body, as the tile hands one to the editor in place. */
    function installBody(handoff: EditorHandoff, value: string): Y.Doc {
      const next = body(value);
      const prepared = handoff.prepareInstall(next);
      if (prepared === null) throw new Error("Missing proposal");
      act(() => prepared.install());
      return next.doc;
    }

    /** A character typed at the end of the heading, the debounce run out. */
    async function typeAtHeadingEnd(editor: Editor, text: string) {
      vi.useFakeTimers();
      act(() => {
        editor.view.dispatch(
          editor.state.tr.insertText(
            text,
            (editor.state.doc.firstChild?.nodeSize ?? 1) - 1,
          ),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(801);
      });
      vi.useRealTimers();
    }

    function replacementPin(): FakeIndexEntry {
      const entry = entryOf("t", {
        kind: "spec",
        title: DEFAULT_TITLE,
        createdAt: 2,
      });
      return {
        ...entry,
        artifact: { ...entry.artifact, createdManually: true },
      };
    }

    it("follows nothing typed in the replacement's body installed in place, and follows its next heading edit once the tile is reopened", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      seam.records.pin("t");
      const first = await mountCollab(
        seam,
        { ready: true, listeners: [] },
        "Alpha",
      );
      act(() => {
        seam.records.lane.upsert([replacementPin()]);
        seam.records.settle();
      });
      const installed = installBody(first.handoff, "Bravo");

      await typeAtHeadingEnd(first.editor, " two");

      await nothingSent(seam);

      // Reopened: a fresh follow binds to the pin's answer, the replacement.
      first.unmount();
      const reopened = await mountCollab(
        seam,
        { ready: true, listeners: [] },
        "Bravo",
      );
      await typeAtHeadingEnd(reopened.editor, " two");

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo two"));
      for (const doc of [first.doc, installed, reopened.doc]) doc.destroy();
    });

    it("follows nothing typed in the original's body once the pin names a replacement and no body was installed", async () => {
      const { seam, editor, docs } = await openCollabFollow();
      act(() => {
        seam.records.lane.upsert([replacementPin()]);
        seam.records.settle();
      });

      await typeAtHeadingEnd(editor, "!");

      await nothingSent(seam);
      for (const doc of docs) doc.destroy();
    });

    it("follows nothing typed in a body installed for the same artifact once the replacement's pin arrives", async () => {
      const { seam, editor, handoff, docs } = await openCollabFollow();
      vi.useFakeTimers();
      // The body is installed while the pin still names the original.
      docs.push(installBody(handoff, "Bravo"));
      act(() => {
        seam.records.lane.upsert([replacementPin()]);
        seam.records.settle();
      });
      act(() => {
        editor.view.dispatch(
          editor.state.tr.insertText(
            " two",
            (editor.state.doc.firstChild?.nodeSize ?? 1) - 1,
          ),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(801);
      });
      vi.useRealTimers();

      await nothingSent(seam);
      for (const doc of docs) doc.destroy();
    });

    it("sends nothing for a replacement with an explicit title, whose body is installed while the host is not ready", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      seam.records.pin("t");
      const readiness: Readiness = { ready: false, listeners: [] };
      const collab = await mountCollab(seam, readiness, "Alpha");
      const explicit = entryOf("t", {
        kind: "spec",
        title: "Alpha",
        createdAt: 2,
      });
      act(() => {
        seam.records.lane.upsert([
          {
            ...explicit,
            artifact: { ...explicit.artifact, createdManually: true },
          },
        ]);
        seam.records.settle();
      });
      const installed = installBody(collab.handoff, "Bravo");
      act(() => {
        readiness.ready = true;
        for (const listener of readiness.listeners) listener();
      });

      await nothingSent(seam);
      collab.doc.destroy();
      installed.destroy();
    });

    it("does not send the old body's pending rename to the replacement", async () => {
      const { seam, editor, handoff, docs } = await openCollabFollow();
      vi.useFakeTimers();
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText("!", 6));
      });
      docs.push(installBody(handoff, "Bravo"));
      act(() => {
        seam.records.lane.upsert([replacementPin()]);
        seam.records.settle();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(801);
      });
      vi.useRealTimers();

      await nothingSent(seam);
      for (const doc of docs) doc.destroy();
    });

    it("keeps the follow and its pending heading when the body installed is the same artifact's: the newest heading is sent", async () => {
      const { seam, editor, handoff, docs } = await openCollabFollow();
      vi.useFakeTimers();
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText("!", 6));
      });
      docs.push(installBody(handoff, "Bravo"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(801);
      });
      vi.useRealTimers();

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
      for (const doc of docs) doc.destroy();
    });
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

describe("a reopened tile whose title already matches its heading", () => {
  const MODES = [["the lane"], ["the projection"]] as const;

  /** A fresh tile over `t` titled "Alpha" with the heading "Alpha", read on the lane or the projection. */
  async function openAlpha(
    onLane: boolean,
    ready: boolean,
  ): Promise<{
    readonly seam: LaneSeam;
    readonly editor: Editor;
    readonly mount: FollowMount;
    readonly readiness: Readiness;
  }> {
    const seam = await openLaneSeam([specEntry("Alpha", true, "spec")]);
    seams.push(seam);
    if (onLane) seam.records.pin("t");
    const readiness: Readiness = { ready, listeners: [] };
    const mount = mountFollow(seam, readiness, "<h1>Alpha</h1>");
    if (!onLane) {
      seedProjection(seam, 1, "Alpha");
      act(() => {
        mount.session.current = null;
        mount.redraw();
      });
    }
    return { seam, editor: mount.editor, mount, readiness };
  }

  /** The title the task shows for `t`, as a peer or the sidebar renames it. */
  function showTitle(seam: LaneSeam, onLane: boolean, title: string): void {
    if (onLane) {
      act(() => {
        seam.records.lane.upsert([specEntry(title, true, "spec")]);
        seam.records.settle();
      });
    } else {
      seedProjection(seam, 1, title);
    }
  }

  /** The host's readiness as `ready`, told to the follow. */
  function setReady(readiness: Readiness, ready: boolean): void {
    act(() => {
      readiness.ready = ready;
      for (const listener of readiness.listeners) listener();
    });
  }

  it.each(MODES)(
    "sends one rename, to the whole heading typed over several updates inside one debounce, on %s",
    async (label) => {
      const { seam, editor } = await openAlpha(label === "the lane", true);

      await typing(editor, async (clock) => {
        for (const title of ["Alpha t", "Alpha tw", "Alpha two"]) {
          clock.type(`<h1>${title}</h1>`);
          await clock.wait(100);
        }
        await clock.wait(801);
      });

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
      await seam.worker.settle();
      expect(seam.requests).toHaveLength(1);
    },
  );

  it.each(MODES)(
    "sends nothing when an explicit rename lands inside that debounce, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        clock.type("<h1>Alpha tw</h1>");
        await clock.wait(100);
        if (onLane) {
          act(() => {
            seam.records.lane.upsert([specEntry("Foo", true, "spec")]);
            seam.records.settle();
          });
        } else {
          seedProjection(seam, 1, "Foo");
        }
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(901);
      });

      await nothingSent(seam);
    },
  );

  it("sends nothing when the projection's row is replaced by one with the same title inside that debounce", async () => {
    const { seam, editor } = await openAlpha(false, true);

    await typing(editor, async (clock) => {
      clock.type("<h1>Alpha t</h1>");
      await clock.wait(100);
      seedProjection(seam, 2, "Alpha");
      await clock.wait(801);
    });

    await nothingSent(seam);
  });

  it.each(MODES)(
    "does not restart the debounce for an edit below the heading, on %s",
    async (label) => {
      const { seam, editor } = await openAlpha(label === "the lane", true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(500);
        clock.type("<h1>Alpha two</h1><p>below</p>");
        await clock.wait(300);
      });

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
    },
  );

  it("sends nothing to a projected replacement with the default title at the flush, nor for a later edit, and follows the next heading once the tile is reopened", async () => {
    const { seam, editor, mount } = await openAlpha(false, true);

    await typing(editor, async (clock) => {
      clock.type("<h1>Alpha two</h1>");
      await clock.wait(100);
      seedProjection(seam, 2, DEFAULT_TITLE);
      await clock.wait(801);
    });
    await nothingSent(seam);
    await typeHeading(editor, "Alpha three");
    await nothingSent(seam);

    mount.unmount();
    const reopened = mountFollow(
      seam,
      { ready: true, listeners: [] },
      "<h1>Alpha</h1>",
    );
    act(() => {
      reopened.session.current = null;
      reopened.redraw();
    });
    await typeHeading(reopened.editor, "Alpha two");

    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
  });

  it("sends nothing to a projected replacement when the pending rename turns deferred and the host is ready again, nor for a later edit", async () => {
    const { seam, editor, readiness } = await openAlpha(false, true);

    await typing(editor, async (clock) => {
      clock.type("<h1>Alpha two</h1>");
      await clock.wait(100);
      seedProjection(seam, 2, "Alpha");
      setReady(readiness, false);
      setReady(readiness, true);
      await clock.wait(801);
    });
    await nothingSent(seam);
    await typeHeading(editor, "Alpha three");
    await nothingSent(seam);
  });

  it.each([[true], [false]])(
    "sends a heading deferred from the start once the host is ready, unless the projected row was replaced meanwhile: %j",
    async (replaced) => {
      const { seam, editor, readiness } = await openAlpha(false, false);
      await typeHeading(editor, "Alpha two");

      if (replaced) seedProjection(seam, 2, "Alpha");
      setReady(readiness, true);

      if (replaced) {
        await nothingSent(seam);
        await typeHeading(editor, "Alpha three");
        await nothingSent(seam);
      } else {
        await sentCount(seam, 1);
        expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
      }
    },
  );

  it("sends a heading typed on the projection before its row existed to nothing, and follows the next heading change", async () => {
    const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
    seams.push(seam);
    const readiness: Readiness = { ready: false, listeners: [] };
    const mount = mountFollow(seam, readiness, "");
    act(() => {
      mount.session.current = null;
      mount.redraw();
    });
    await typeHeading(mount.editor, "Hello");

    seedProjection(seam, 1, DEFAULT_TITLE);
    setReady(readiness, true);
    await nothingSent(seam);

    await typeHeading(mount.editor, "Hello world");
    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Hello world"));
  });

  it.each(MODES)(
    "retires a pending rename once a peer's title was seen, though the title is restored before the debounce, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Foo");
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Alpha");
        await clock.wait(1000);
      });

      await nothingSent(seam);
    },
  );

  it("keeps the pending rename of a carried run, and its debounce, across a body-only edit in an editor that opens on another heading", async () => {
    const { seam, editor, mount } = await openAlpha(true, true);

    await typing(editor, async (clock) => {
      clock.type("<h1>Alpha t</h1>");
      seam.handle.store.setState({ writeSessionEnded: true });
      act(() => mount.setEditable(false));
      editor.commands.setContent("<h1>Bravo</h1>");
      seam.handle.store.setState({ writeSessionEnded: false });
      act(() => mount.setEditable(true));
      await clock.wait(500);
      clock.type("<h1>Bravo</h1><p>below</p>");
      await clock.wait(300);
    });

    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha t"));
    await seam.worker.settle();
    expect(seam.requests).toHaveLength(1);
  });

  /** The lane's entry for `t` as a later artifact under the id: hand-created, made at createdAt 2. */
  function laterEntry(title: string): FakeIndexEntry {
    const entry = entryOf("t", { kind: "spec", title, createdAt: 2 });
    return { ...entry, artifact: { ...entry.artifact, createdManually: true } };
  }

  it.each(MODES)(
    "stays bound to the artifact shown while idle when a replacement is shown before any edit, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      const mount = mountFollow(seam, { ready: true, listeners: [] }, "");
      if (onLane) {
        act(() => {
          seam.records.pin("t");
        });
        act(() => {
          seam.records.lane.upsert([laterEntry(DEFAULT_TITLE)]);
          seam.records.settle();
        });
      } else {
        act(() => {
          mount.session.current = null;
          mount.redraw();
        });
        seedProjection(seam, 1, DEFAULT_TITLE);
        seedProjection(seam, 2, DEFAULT_TITLE);
      }

      await typeHeading(mount.editor, "Hello");
      await nothingSent(seam);
      await typeHeading(mount.editor, "Hello world");
      await nothingSent(seam);
    },
  );

  it("stays bound to the artifact shown while the tile cannot edit when a replacement is shown before it can", async () => {
    const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
    seams.push(seam);
    const mount = mountFollow(seam, { ready: true, listeners: [] }, "");
    act(() => {
      mount.session.current = null;
      mount.setEditable(false);
    });
    seedProjection(seam, 1, DEFAULT_TITLE);
    seedProjection(seam, 2, DEFAULT_TITLE);
    act(() => mount.setEditable(true));

    await typeHeading(mount.editor, "Hello");

    await nothingSent(seam);
  });

  it.each(MODES)(
    "retires a rename deferred while paused once a competing title is seen, though the title is restored, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor, readiness } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        setReady(readiness, false);
        showTitle(seam, onLane, "Foo");
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Alpha");
        setReady(readiness, true);
        await clock.wait(1000);
      });

      await nothingSent(seam);
    },
  );

  it.each(MODES)(
    "sends nothing when a peer sets the default title before the flush, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, DEFAULT_TITLE);
        await clock.wait(1000);
      });

      await nothingSent(seam);
    },
  );

  it.each(MODES)(
    "keeps a rename accepted on the title the row read across a pause, and sends it once, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor, readiness } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Alpha t");
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(100);
        setReady(readiness, false);
        setReady(readiness, true);
        await clock.wait(1000);
      });

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
      await seam.worker.settle();
      expect(seam.requests).toHaveLength(1);
    },
  );

  it("judges an edit made while paused when it is made: a competing title seen then is not forgotten at resume", async () => {
    const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
    seams.push(seam);
    seam.records.pin("t");
    const readiness: Readiness = { ready: false, listeners: [] };
    const mount = mountFollow(seam, readiness, "");
    act(() => {
      seam.records.lane.upsert([specEntry("Foo", true, "spec")]);
      seam.records.settle();
    });
    await typeHeading(mount.editor, "Hello");

    act(() => {
      seam.records.lane.upsert([specEntry(DEFAULT_TITLE, true, "spec")]);
      seam.records.settle();
    });
    setReady(readiness, true);
    await nothingSent(seam);

    await typeHeading(mount.editor, "Hello world");
    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Hello world"));
  });

  it("keeps following after an accepted deferral is sent once the pin returns from a gap: the heading typed in the gap counts as seen", async () => {
    const { seam, editor, readiness } = await openAlpha(true, true);

    await typing(editor, async (clock) => {
      clock.type("<h1>Alpha t</h1>");
      await clock.wait(100);
      setReady(readiness, false);
      act(() => {
        seam.records.lane.remove([markerOf("t")]);
        seam.records.settle();
      });
      clock.type("<h1>Alpha two</h1>");
      await clock.wait(100);
      act(() => {
        seam.records.lane.upsert([specEntry("Alpha", true, "spec")]);
        seam.records.settle();
      });
    });
    setReady(readiness, true);
    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
    await committed(seam, 0);
    act(() => {
      seam.records.lane.upsert([specEntry("Alpha two", true, "spec")]);
      seam.records.settle();
    });

    await typeHeading(editor, "Alpha three");

    await sentCount(seam, 2);
    expect(seam.requests[1].intent).toMatchObject(renameOf("Alpha three"));
  });

  it.each([[true], [false]])(
    "sends a heading deferred unjudged across a same-mode carry, whether or not a paragraph is edited while the host is still not ready: %j",
    async (editsParagraph) => {
      const { seam, editor, mount, readiness } = await openAlpha(true, false);
      act(() => {
        seam.records.lane.remove([markerOf("t")]);
        seam.records.settle();
      });
      await typeHeading(editor, "Alpha two");

      handOff(seam, mount, seam.records.session);
      act(() => {
        seam.records.lane.upsert([specEntry("Alpha", true, "spec")]);
        seam.records.settle();
      });
      if (editsParagraph) {
        await typeContent(editor, "<h1>Alpha two</h1><p>below</p>");
      }
      setReady(readiness, true);

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha two"));
    },
  );

  /**
   * The request at `index` is refused by the host, and the worker has taken
   * the refusal.
   */
  async function refuse(seam: LaneSeam, index: number): Promise<void> {
    const request = seam.requests[index];
    request.answer({
      ok: false,
      failure: {
        kind: "rejected",
        resolution: {
          kind: "rejected",
          code: "RPC_ERROR",
          reason: "host refused",
          retryable: false,
        },
      },
    });
    await vi.waitFor(() =>
      expect(seam.commandOf(request.commandId).state).toBe("rejected"),
    );
  }

  /** The rename field of `t` is reserved by a request the seam still holds. */
  async function renameFieldReserved(seam: LaneSeam): Promise<void> {
    await vi.waitFor(() =>
      expect(
        seam.handle.store.getState().occupiedWriteFields[
          writeFieldKey("rename", "t")
        ],
      ).toBe(true),
    );
  }

  it.each([["the default title"], ["a title matching the heading"]])(
    "judges a heading typed while the run's own rename settles when it resumes, though the row has not caught up with the write: %s",
    async (label) => {
      const matching = label === "a title matching the heading";
      const { seam, editor } = matching
        ? await openAlpha(true, true)
        : await openFollow(specEntry(DEFAULT_TITLE, true, "spec"));
      const preWrite = matching ? "Alpha" : DEFAULT_TITLE;
      try {
        seam.holdEnqueue();
        await typeHeading(editor, "Bravo");
        // The window: the field is reserved and nothing is drawn over the row yet.
        await renameFieldReserved(seam);
        const pin = readArtifactPin(seam.records.session, "t", "row");
        if (pin.state !== "live") throw new Error("the pin is not live");
        expect(
          drawnIndexArtifact(
            pin.row.artifact,
            seam.handle.store.getState().indexWrites,
          ).title,
        ).toBe(preWrite);

        await typeHeading(editor, "Bravo two");
        seam.releaseEnqueue();
        await sentCount(seam, 1);
        expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
        await committed(seam, 0);
        act(() => {
          seam.records.lane.upsert([specEntry("Bravo", true, "spec")]);
          seam.records.settle();
        });

        await sentCount(seam, 2);
        expect(seam.requests[1].intent).toMatchObject(renameOf("Bravo two"));
      } finally {
        seam.releaseEnqueue();
      }
    },
  );

  it("judges out a heading typed while the run's own rename settles when the row shows a peer's title, though the title is restored and the rename refused", async () => {
    const { seam, editor } = await openAlpha(true, true);
    try {
      seam.holdEnqueue();
      await typeHeading(editor, "Bravo");
      await renameFieldReserved(seam);
      act(() => {
        seam.records.lane.upsert([specEntry("Foo", true, "spec")]);
        seam.records.settle();
      });

      await typeHeading(editor, "Bravo two");
      act(() => {
        seam.records.lane.upsert([specEntry("Alpha", true, "spec")]);
        seam.records.settle();
      });
      seam.releaseEnqueue();
      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
      await refuse(seam, 0);
      await seam.worker.settle();
      await seam.worker.settle();

      expect(seam.requests).toHaveLength(1);
    } finally {
      seam.releaseEnqueue();
    }
  });

  it("takes a fresh edit made just after a carried, unjudged heading whose title the row has since taken", async () => {
    const { seam, editor, mount, readiness } = await openAlpha(true, false);
    act(() => {
      seam.records.lane.remove([markerOf("t")]);
      seam.records.settle();
    });
    await typeHeading(editor, "Alpha two");

    handOff(seam, mount, seam.records.session);
    act(() => {
      seam.records.lane.upsert([specEntry("Alpha two", true, "spec")]);
      seam.records.settle();
    });
    await typeHeading(editor, "Alpha three");
    setReady(readiness, true);

    await sentCount(seam, 1);
    expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha three"));
  });

  /** The row of `t` goes away, as a pin gap or a projection without it. */
  function loseRow(seam: LaneSeam, onLane: boolean): void {
    if (onLane) {
      act(() => {
        seam.records.lane.remove([markerOf("t")]);
        seam.records.settle();
      });
    } else {
      seam.handle.store.setState({ artifacts: { byId: {}, allIds: [] } });
    }
  }

  it.each(MODES)(
    "judges a later edit as usual once a peer's title voided the run's own rename, though the title is restored while it settles, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);
      try {
        seam.holdEnqueue();
        await typeHeading(editor, "Bravo");
        await renameFieldReserved(seam);
        showTitle(seam, onLane, "Foo");
        await typeHeading(editor, "Bravo two");
        showTitle(seam, onLane, "Alpha");
        await typeHeading(editor, "Bravo three");

        seam.releaseEnqueue();
        await sentCount(seam, 1);
        expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
        await refuse(seam, 0);
        await seam.worker.settle();
        await seam.worker.settle();

        expect(seam.requests).toHaveLength(1);
      } finally {
        seam.releaseEnqueue();
      }
    },
  );

  it.each(MODES)(
    "takes a fresh edit just after a heading typed during a pin gap in the same run, once the artifact returns with that title, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor, readiness } = await openAlpha(onLane, false);
      loseRow(seam, onLane);
      await typeHeading(editor, "Alpha two");

      showTitle(seam, onLane, "Alpha two");
      await typeHeading(editor, "Alpha three");
      setReady(readiness, true);

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha three"));
    },
  );

  it.each(MODES)(
    "sends nothing of a heading typed during a record gap once the row returns with the title a peer's title had broken the follow from, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor, readiness } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Foo");
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(100);
        setReady(readiness, false);
        loseRow(seam, onLane);
        clock.type("<h1>Alpha three</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Alpha");
        setReady(readiness, true);
        await clock.wait(1000);
      });

      await nothingSent(seam);
    },
  );

  it.each(MODES)(
    "sends nothing of a heading typed while paused over the row restored with the title a peer's title had broken the follow from, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor, readiness } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        await clock.wait(100);
        showTitle(seam, onLane, "Foo");
        clock.type("<h1>Alpha two</h1>");
        await clock.wait(100);
        setReady(readiness, false);
        showTitle(seam, onLane, "Alpha");
        clock.type("<h1>Alpha three</h1>");
        await clock.wait(100);
        setReady(readiness, true);
        await clock.wait(1000);
      });

      await nothingSent(seam);
    },
  );

  it.each([
    ["the lane", "refused", "Alpha"],
    ["the lane", "committed", "Bravo"],
    ["the projection", "refused", "Alpha"],
    ["the projection", "committed", "Bravo"],
  ] as const)(
    "sends only the run's own rename when a peer's title is seen while it settles and a record gap follows, on %s, once it is %s",
    async (label, settlement, restoredTitle) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);
      try {
        seam.holdEnqueue();
        await typeHeading(editor, "Bravo");
        await renameFieldReserved(seam);
        await typeHeading(editor, "Bravo two");
        showTitle(seam, onLane, "Foo");
        await typeHeading(editor, "Bravo three");
        loseRow(seam, onLane);
        await typeHeading(editor, "Bravo four");
        showTitle(seam, onLane, restoredTitle);

        seam.releaseEnqueue();
        await sentCount(seam, 1);
        expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
        if (settlement === "refused") await refuse(seam, 0);
        else await committed(seam, 0);
        await seam.worker.settle();
        await seam.worker.settle();

        expect(seam.requests).toHaveLength(1);
      } finally {
        seam.releaseEnqueue();
      }
    },
  );

  it.each(MODES)(
    "sends the heading typed while the run's own rename settles once the rename is refused and the row still shows the title it read, on %s",
    async (label) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);
      try {
        seam.holdEnqueue();
        await typeHeading(editor, "Bravo");
        await renameFieldReserved(seam);
        await typeHeading(editor, "Bravo two");

        seam.releaseEnqueue();
        await sentCount(seam, 1);
        expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
        await refuse(seam, 0);

        await sentCount(seam, 2);
        expect(seam.requests[1].intent).toMatchObject(renameOf("Bravo two"));
      } finally {
        seam.releaseEnqueue();
      }
    },
  );

  /**
   * The host commits the request at `index`, and the command ends in `state`.
   * The follow settles the rename as committed. What the worker records
   * after that is the command's state: on the lane, a peer's row shown
   * before the answer makes it "superseded"; on the projection it stays
   * "committed".
   */
  async function answeredAs(
    seam: LaneSeam,
    index: number,
    state: "committed" | "superseded",
  ): Promise<void> {
    const request = seam.requests[index];
    request.answer(COMMITTED_AT_SEAM);
    await vi.waitFor(() =>
      expect(seam.commandOf(request.commandId).state).toBe(state),
    );
  }

  it.each([
    [
      "the lane",
      "a peer sets that heading before the settlement, and the worker then records the committed write as superseded",
    ],
    ["the projection", "a peer sets that heading before the settlement"],
    ["the lane", "no peer renames it"],
    ["the projection", "no peer renames it"],
  ] as const)(
    "judges a heading typed while a carried rename settles on the title it leaves, though the successor opened on another heading, on %s: %s",
    async (label, scenario) => {
      const onLane = label === "the lane";
      const peer = scenario !== "no peer renames it";
      const { seam, editor, mount } = await openAlpha(onLane, true);

      await typing(editor, async (clock) => {
        clock.type("<h1>Alpha t</h1>");
        seam.handle.store.setState({ writeSessionEnded: true });
        act(() => mount.setEditable(false));
        editor.commands.setContent("<h1>Bravo</h1>");
        seam.handle.store.setState({ writeSessionEnded: false });
        act(() => mount.setEditable(true));
        await clock.wait(900);
      });
      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Alpha t"));

      await typeHeading(editor, "Bravo two");
      if (peer) {
        showTitle(seam, onLane, "Bravo");
        await answeredAs(seam, 0, onLane ? "superseded" : "committed");
        await seam.worker.settle();
        await seam.worker.settle();
        expect(seam.requests).toHaveLength(1);
      } else {
        showTitle(seam, onLane, "Alpha t");
        await committed(seam, 0);
        await sentCount(seam, 2);
        expect(seam.requests[1].intent).toMatchObject(renameOf("Bravo two"));
      }
    },
  );

  it.each([
    ["the lane", "refused"],
    ["the lane", "committed, then recorded as superseded by the peer's title"],
    ["the projection", "refused"],
    ["the projection", "committed"],
  ] as const)(
    "sends nothing of a heading typed while the run's own rename settles once a peer sets the default title, on %s, once it is %s",
    async (label, settlement) => {
      const onLane = label === "the lane";
      const { seam, editor } = await openAlpha(onLane, true);

      await typeHeading(editor, "Bravo");
      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo"));
      await typeHeading(editor, "Bravo two");
      showTitle(seam, onLane, DEFAULT_TITLE);
      if (settlement === "refused") await refuse(seam, 0);
      else await answeredAs(seam, 0, onLane ? "superseded" : "committed");
      await seam.worker.settle();
      await seam.worker.settle();

      expect(seam.requests).toHaveLength(1);
    },
  );

  /**
   * The follow's rename "Bravo" of "Alpha" queued behind an unanswered write,
   * with "Bravo two" owed behind it, once a peer has set "Foo" and then
   * `finalTitle`.
   */
  async function renameOwedBehindBlocker(finalTitle: string) {
    const seam = await openLaneSeam([
      specEntry("Alpha", true, "spec"),
      entryOf("b", { kind: "spec", title: "other" }),
    ]);
    seams.push(seam);
    seam.records.pin("t");
    seam.records.pin("b");
    const { editor } = mountFollow(
      seam,
      { ready: true, listeners: [] },
      "<h1>Alpha</h1>",
    );
    // An unanswered write ahead of it keeps the queue from sending the rename.
    const blocker = await seam.handle.store.getState().enqueueWriteCommand({
      kind: "rename-artifact",
      artifactId: "b",
      title: "blocker",
    });
    if (blocker === null) throw new Error("the blocker was refused");
    await sentCount(seam, 1);
    await typeHeading(editor, "Bravo");
    await vi.waitFor(() => expect(seam.enqueued).toHaveLength(2));
    await typeHeading(editor, "Bravo two");
    // The worker hears both of the peer's titles only once main shows the last.
    seam.holdEvidence();
    showTitle(seam, true, "Foo");
    showTitle(seam, true, finalTitle);
    seam.releaseEvidence();
    await seam.worker.settle();
    const renameState = () =>
      (seam.worker.view().writeCommands ?? []).find(
        (command) => command.commandId !== blocker,
      )?.state;
    return { seam, editor, renameState };
  }

  it.each([
    ["Bravo", false],
    [DEFAULT_TITLE, true],
  ] as const)(
    "sends nothing of a heading owed behind a queued rename that the title the pin shows at its turn, %s, supersedes, nor of a paragraph edited after, on the lane; follows a fresh heading: %s",
    async (finalTitle, followsFreshHeading) => {
      const { seam, editor, renameState } =
        await renameOwedBehindBlocker(finalTitle);
      expect(renameState()).toBe("pending");

      seam.requests[0].answer(COMMITTED_AT_SEAM);
      await vi.waitFor(() => expect(renameState()).toBe("superseded"));
      await seam.worker.settle();
      await seam.worker.settle();

      expect(seam.requests).toHaveLength(1);
      expect(seam.enqueued).toHaveLength(2);

      await typeContent(editor, "<h1>Bravo two</h1><p>below</p>");
      await seam.worker.settle();
      await seam.worker.settle();

      expect(seam.requests).toHaveLength(1);
      expect(seam.enqueued).toHaveLength(2);

      if (followsFreshHeading) {
        await typeHeading(editor, "Bravo three");
        await vi.waitFor(() => expect(seam.enqueued).toHaveLength(3));
      }
    },
  );

  it("sends a queued rename, then the heading owed behind it, when the pin shows the title it was made on again by its turn, on the lane", async () => {
    const { seam } = await renameOwedBehindBlocker("Alpha");

    seam.requests[0].answer(COMMITTED_AT_SEAM);
    await sentCount(seam, 2);
    expect(seam.requests[1].intent).toMatchObject(renameOf("Bravo"));
    showTitle(seam, true, "Bravo");
    await committed(seam, 1);

    await sentCount(seam, 3);
    expect(seam.enqueued).toHaveLength(3);
    expect(seam.requests[2].intent).toMatchObject(renameOf("Bravo two"));
    await seam.worker.settle();
    await seam.worker.settle();
    expect(seam.requests).toHaveLength(3);
  });
});

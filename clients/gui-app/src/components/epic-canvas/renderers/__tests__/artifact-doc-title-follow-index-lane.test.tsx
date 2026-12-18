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

/** The projection's row of `t`: a hand-created spec made at `createdAt`. */
function seedProjection(seam: LaneSeam, createdAt: number): void {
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
}

/** What the follow asks of the host's readiness, which a case may hold back. */
interface Readiness {
  ready: boolean;
  readonly listeners: (() => void)[];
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

/** The follow hook over `seam`, with the row pin of `t` not yet held. */
function mountFollow(seam: LaneSeam, readiness: Readiness): FollowMount {
  const editor = new Editor({ extensions: [StarterKit], content: "" });
  editors.push(editor);
  const session: { current: ArtifactIndexSession | null } = {
    current: seam.records.session,
  };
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
        subscribeReadiness: (listener) => {
          readiness.listeners.push(listener);
          return () => undefined;
        },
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
  const mount = mountFollow(seam, { ready: true, listeners: [] });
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
        const { editor } = mountFollow(seam, readiness);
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
        const { editor } = mountFollow(seam, readiness);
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

    it("carries a heading owed on the projection to the index lane bound to the artifact it was read against: the original sends it, a replacement does not", async () => {
      for (const createdAt of [1, 2]) {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        const readiness: Readiness = { ready: false, listeners: [] };
        const mount = mountFollow(seam, readiness);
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
                createdAt: 1,
                updatedAt: 1,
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
        await typeHeading(mount.editor, "Hello");

        // The session ends its writes, and the run that owes "Hello" carries it.
        seam.handle.store.setState({ writeSessionEnded: true });
        act(() => mount.setEditable(false));
        seam.handle.store.setState({ writeSessionEnded: false });
        act(() => {
          mount.session.current = seam.records.session;
          mount.setEditable(true);
        });
        if (createdAt === 2) deliver(seam, replacement());
        act(() => {
          seam.records.pin("t");
        });
        act(() => {
          readiness.ready = true;
          for (const listener of readiness.listeners) listener();
        });

        if (createdAt === 2) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      }
    });

    it.each([[1], [2]])(
      "keeps the artifact an owed projected heading was read against across a paragraph edit, once the projected row is created at %d and the lane's pin answers it",
      async (createdAt) => {
        const seam = await openLaneSeam([
          specEntry(DEFAULT_TITLE, true, "spec"),
        ]);
        seams.push(seam);
        const readiness: Readiness = { ready: false, listeners: [] };
        const mount = mountFollow(seam, readiness);
        seedProjection(seam, 1);
        act(() => {
          mount.session.current = null;
          mount.redraw();
        });
        await typeHeading(mount.editor, "Hello");
        // The row becomes another one while only a paragraph is edited.
        seedProjection(seam, createdAt);
        await typeContent(mount.editor, "<h1>Hello</h1><p>below</p>");

        seam.handle.store.setState({ writeSessionEnded: true });
        act(() => mount.setEditable(false));
        seam.handle.store.setState({ writeSessionEnded: false });
        act(() => {
          mount.session.current = seam.records.session;
          mount.setEditable(true);
        });
        if (createdAt === 2) deliver(seam, replacement());
        act(() => {
          seam.records.pin("t");
        });
        act(() => {
          readiness.ready = true;
          for (const listener of readiness.listeners) listener();
        });

        if (createdAt === 2) {
          await nothingSent(seam);
        } else {
          await sentCount(seam, 1);
          expect(seam.requests[0].intent).toMatchObject(renameOf("Hello"));
        }
      },
    );

    it("leaves a body-only edit alone while the heading stays what was typed before any answer, and follows the first heading that changes", async () => {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      const readiness: Readiness = { ready: false, listeners: [] };
      const { editor } = mountFollow(seam, readiness);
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

    /** The collab editor over body `Alpha`, with the follow mounted on it and the pin bound to the original. */
    async function openCollabFollow(): Promise<{
      readonly seam: LaneSeam;
      readonly editor: Editor;
      readonly handoff: EditorHandoff;
      readonly docs: Y.Doc[];
    }> {
      const seam = await openLaneSeam([specEntry(DEFAULT_TITLE, true, "spec")]);
      seams.push(seam);
      seam.records.pin("t");
      const first = body("Alpha");
      const registration: { current: EditorHandoff | null } = {
        current: null,
      };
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
            isServerReady: () => true,
            subscribeReadiness: () => () => undefined,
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
        seam,
        editor,
        handoff: registration.current,
        docs: [first.doc],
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

    it("follows a heading typed in the replacement's body, installed in place under the same id", async () => {
      const { seam, editor, handoff, docs } = await openCollabFollow();
      act(() => {
        seam.records.lane.upsert([replacementPin()]);
        seam.records.settle();
      });
      docs.push(installBody(handoff, "Bravo"));

      await typeAtHeadingEnd(editor, " two");

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo two"));
      for (const doc of docs) doc.destroy();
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

    it("follows the first heading typed in a body delivered before the replacement's pin", async () => {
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

      await sentCount(seam, 1);
      expect(seam.requests[0].intent).toMatchObject(renameOf("Bravo two"));
      for (const doc of docs) doc.destroy();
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

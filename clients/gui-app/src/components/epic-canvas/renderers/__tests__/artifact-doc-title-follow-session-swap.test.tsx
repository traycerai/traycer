/**
 * A heading rename waiting out its debounce while the task's session is
 * replaced. The registry's own in-place swap, the provider that follows it and
 * the rename mutation are real; each session records the write commands it is
 * given.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import {
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";

const EPIC_ID = "epic-title-follow-session-swap";
const ARTIFACT_ID = "artifact-title-follow-session-swap";
const VIEW_TAB_ID = "tab-title-follow-session-swap";
const HOST_ID = "test-host";
const DEFAULT_TITLE = "New spec";
const RENAME_PERSIST_DEBOUNCE_MS = 800;

const noReadinessSubscription = (_listener: () => void) => () => undefined;

const editors: Editor[] = [];

function makeEditor(): Editor {
  const editor = new Editor({ extensions: [StarterKit], content: "" });
  editors.push(editor);
  return editor;
}

function artifactNode(): EpicArtifactRef {
  return {
    id: ARTIFACT_ID,
    instanceId: "inst-1",
    type: "spec",
    name: DEFAULT_TITLE,
    hostId: HOST_ID,
  };
}

interface RecordingSession {
  readonly session: OpenedStoreForTest;
  /** The write commands the session was given, in order. */
  readonly writes: EpicWriteCommandIntent[];
  /** Sets the title the session's artifact row reads. */
  setTitle(title: string): void;
}

/**
 * A session whose store reads one hand-created spec. The write commands its
 * queue is given are recorded and left pending: what the queue does with them
 * is not this file's question.
 */
function recordingSession(): RecordingSession {
  const writes: EpicWriteCommandIntent[] = [];
  const session = openLoadedEpicSession(EPIC_ID);
  let title = DEFAULT_TITLE;
  const state = session.store.getState;
  vi.spyOn(session.store, "getState").mockImplementation(() => {
    const row: ArtifactProjection = {
      id: ARTIFACT_ID,
      kind: "spec",
      title,
      folderName: "",
      parentId: null,
      artifactRoomId: null,
      createdAt: 0,
      updatedAt: 0,
      status: null,
      createdManually: true,
    };
    return {
      ...state(),
      artifacts: { byId: { [ARTIFACT_ID]: row }, allIds: [ARTIFACT_ID] },
      submitWriteCommand: (intent) => {
        writes.push(intent);
        return Promise.resolve("command-1");
      },
      waitForWriteCommand: () => new Promise(() => undefined),
    };
  });
  return {
    session,
    writes,
    setTitle: (next) => {
      title = next;
    },
  };
}

interface HookProps {
  readonly editor: Editor | null;
  readonly editable: boolean;
  readonly serverReady: boolean;
  readonly isServerReady: () => boolean;
}

function renderTitleFollowWith(initialProps: HookProps) {
  return renderHook(
    (props: HookProps) =>
      useArtifactDocTitleFollow({
        editor: props.editor,
        epicId: EPIC_ID,
        node: artifactNode(),
        viewTabId: VIEW_TAB_ID,
        editable: props.editable,
        serverReady: props.serverReady,
        isServerReady: props.isServerReady,
        subscribeReadiness: noReadinessSubscription,
      }),
    {
      initialProps,
      wrapper: ({ children }) => (
        <FollowMountedEpicSession epicId={EPIC_ID}>
          {children}
        </FollowMountedEpicSession>
      ),
    },
  );
}

function renderTitleFollow(editor: Editor) {
  return renderTitleFollowWith({
    editor,
    editable: true,
    serverReady: true,
    isServerReady: () => true,
  });
}

function renames(session: RecordingSession): EpicWriteCommandIntent[] {
  return session.writes.filter((intent) => intent.kind === "rename-artifact");
}

describe("a heading rename waiting out its debounce while the task's session is replaced", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __getOpenEpicRegistryForTests().disposeAll();
  });

  afterEach(() => {
    cleanup();
    editors.splice(0).forEach((editor) => editor.destroy());
    __getOpenEpicRegistryForTests().disposeAll();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A heading typed over the outgoing session, then the swap, before the debounce. */
  function typeThenReplace() {
    const outgoing = recordingSession();
    const successor = recordingSession();
    mountEpicSession(outgoing.session);
    const editor = makeEditor();
    renderTitleFollow(editor);
    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
    });
    act(() => {
      replaceMountedEpicSession(outgoing.session, successor.session);
    });
    return { outgoing, successor };
  }

  it("sends the rename through the session when it is not replaced", async () => {
    const only = recordingSession();
    mountEpicSession(only.session);
    const editor = makeEditor();
    renderTitleFollow(editor);

    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
    });
    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));

    expect(renames(only)).toEqual([
      { kind: "rename-artifact", artifactId: ARTIFACT_ID, title: "Zeta" },
    ]);
  });

  it("defers a heading follow until the server is ready, then sends it once", async () => {
    const session = recordingSession();
    mountEpicSession(session.session);
    const editor = makeEditor();
    let serverReady = false;
    const isServerReady = (): boolean => serverReady;
    const rendered = renderTitleFollowWith({
      editor,
      editable: true,
      serverReady: false,
      isServerReady,
    });

    act(() => {
      editor.commands.setContent("<h1>Deferred title</h1>", {
        emitUpdate: true,
      });
    });
    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));
    expect(renames(session)).toEqual([]);

    serverReady = true;
    act(() =>
      rendered.rerender({
        editor,
        editable: true,
        serverReady: true,
        isServerReady,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));
    expect(renames(session)).toEqual([
      {
        kind: "rename-artifact",
        artifactId: ARTIFACT_ID,
        title: "Deferred title",
      },
    ]);
  });

  it.each([false, true])(
    "carries a deferred first heading through session replacement (explicit: %s)",
    async (explicit) => {
      const outgoing = recordingSession();
      const successor = recordingSession();
      mountEpicSession(outgoing.session);
      const editor = makeEditor();
      let ready = false;
      const isServerReady = () => ready;
      const rendered = renderTitleFollowWith({
        editor,
        editable: true,
        serverReady: false,
        isServerReady,
      });
      act(() => {
        editor.commands.setContent("<h1>First heading</h1>", {
          emitUpdate: true,
        });
      });
      act(() => replaceMountedEpicSession(outgoing.session, successor.session));
      if (explicit) successor.setTitle("Explicit title");
      ready = true;
      act(() =>
        rendered.rerender({
          editor,
          editable: true,
          serverReady: true,
          isServerReady,
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));
      expect(renames(outgoing)).toEqual([]);
      expect(renames(successor)).toEqual(
        explicit
          ? []
          : [
              {
                kind: "rename-artifact",
                artifactId: ARTIFACT_ID,
                title: "First heading",
              },
            ],
      );
    },
  );

  it("sends the rename through the successor once the debounce has elapsed", async () => {
    const { outgoing, successor } = typeThenReplace();

    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));

    expect({
      outgoing: renames(outgoing),
      successor: renames(successor),
    }).toEqual({
      outgoing: [],
      successor: [
        { kind: "rename-artifact", artifactId: ARTIFACT_ID, title: "Zeta" },
      ],
    });
  });

  it.each<{
    readonly label: string;
    readonly firstRun: (editor: Editor) => HookProps;
  }>([
    {
      label: "has no editor yet",
      firstRun: () => ({
        editor: null,
        editable: true,
        serverReady: true,
        isServerReady: () => true,
      }),
    },
    {
      label: "is not editable yet",
      firstRun: (editor) => ({
        editor,
        editable: false,
        serverReady: true,
        isServerReady: () => true,
      }),
    },
  ])(
    "sends the rename through the successor when its first run $label",
    async ({ firstRun }) => {
      const outgoing = recordingSession();
      const successor = recordingSession();
      mountEpicSession(outgoing.session);
      const editor = makeEditor();
      const rendered = renderTitleFollowWith({
        editor,
        editable: true,
        serverReady: true,
        isServerReady: () => true,
      });
      act(() => {
        editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
      });
      // The swap and the successor's first render land in one commit.
      act(() => {
        replaceMountedEpicSession(outgoing.session, successor.session);
        rendered.rerender(firstRun(editor));
      });
      act(() => {
        rendered.rerender({
          editor,
          editable: true,
          serverReady: true,
          isServerReady: () => true,
        });
      });

      await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));

      expect({
        outgoing: renames(outgoing),
        successor: renames(successor),
      }).toEqual({
        outgoing: [],
        successor: [
          { kind: "rename-artifact", artifactId: ARTIFACT_ID, title: "Zeta" },
        ],
      });
    },
  );

  it("sends the rename through the successor when the debounce fires after the session ended its writes and before the effect's cleanup", async () => {
    const outgoing = recordingSession();
    const successor = recordingSession();
    mountEpicSession(outgoing.session);
    const editor = makeEditor();
    renderTitleFollow(editor);
    act(() => {
      editor.commands.setContent("<h1>Zeta</h1>", { emitUpdate: true });
    });
    // The session ends its writes; the task's registry entry still names it,
    // so the hook has not been given the successor and its cleanup has not run.
    act(() => {
      outgoing.session.store.getState().detachTransport();
    });
    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));
    act(() => {
      replaceMountedEpicSession(outgoing.session, successor.session);
    });
    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));

    expect({
      outgoing: renames(outgoing),
      successor: renames(successor),
    }).toEqual({
      outgoing: [],
      successor: [
        { kind: "rename-artifact", artifactId: ARTIFACT_ID, title: "Zeta" },
      ],
    });
  });

  it("drops the carried title when the successor already has an explicit rename", async () => {
    const { outgoing, successor } = typeThenReplace();
    successor.setTitle("Explicit title");

    await act(() => vi.advanceTimersByTimeAsync(RENAME_PERSIST_DEBOUNCE_MS));

    expect({
      outgoing: renames(outgoing),
      successor: renames(successor),
    }).toEqual({ outgoing: [], successor: [] });
  });
});

import { act, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useSyncExternalStore } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import {
  useWaitRigHooks,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useArtifactServerActions } from "../use-artifact-server-actions";
import { useArtifactDocTitleFollow } from "../use-artifact-doc-title-follow";

const noop = (): void => undefined;

function FollowTitle({
  rig,
  editor,
  handle,
}: {
  readonly rig: WaitRig;
  readonly editor: Editor;
  readonly handle: OpenEpicStoreHandle;
}) {
  const artifactId = rig.documents[0].artifactId;
  const gate = useArtifactServerActions({
    handle,
    epicId: rig.epicId,
    viewTabId: rig.tabId,
    artifactId,
    artifactKind: "spec",
    held: false,
    editable: true,
    canDraftComment: true,
    hasRole: true,
    hasPositiveLoss: false,
  });
  useArtifactDocTitleFollow({
    editor,
    epicId: rig.epicId,
    viewTabId: rig.tabId,
    editable: true,
    node: {
      type: "spec",
      id: artifactId,
      instanceId: "synthetic-instance",
      name: "Document",
      hostId: "host-a",
    },
    serverReady: gate.canWrite,
    isServerReady: gate.canWriteNow,
    subscribeReadiness: gate.subscribeReadiness,
  });
  return null;
}

function SessionFollowTitle({
  rig,
  editor,
}: {
  readonly rig: WaitRig;
  readonly editor: Editor;
}) {
  const snapshot = useSyncExternalStore(
    (listener) => rig.controller.subscribe(listener),
    () => rig.controller.readTabSnapshot(rig.epicId, rig.tabId),
  );
  if (snapshot.handle === null) throw new Error("Expected an open session");
  return (
    <EpicSessionContext.Provider value={snapshot.handle}>
      <EpicSessionPresentationContext.Provider
        value={{
          ...snapshot.presentation,
          retry: noop,
          openOnOriginalHost: noop,
        }}
      >
        <FollowTitle rig={rig} editor={editor} handle={snapshot.handle} />
      </EpicSessionPresentationContext.Provider>
    </EpicSessionContext.Provider>
  );
}

describe("title follow against a real session", () => {
  useWaitRigHooks();

  it("defers a heading changed during a move and enqueues it once after readiness", async () => {
    const rig = await openAllOnPool("real-title-follow", 1);
    const artifactId = rig.documents[0].artifactId;
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeeds(computer, artifactId);
    await waitFor(() => expect(rig.servingHostId()).toBe("host-a"));
    const outgoing = rig.controller.readTabSnapshot(
      rig.epicId,
      rig.tabId,
    ).handle;
    if (outgoing === null) throw new Error("Expected outgoing session");
    const editor = new Editor({
      extensions: [StarterKit],
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: `Document ${artifactId}` }],
          },
        ],
      },
    });
    onTestFinished(() => editor.destroy());
    render(<SessionFollowTitle rig={rig} editor={editor} />);
    act(() => rig.computerGoesAway());
    await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
    vi.useFakeTimers();
    act(() => {
      editor.commands.setContent("<h1>Synthetic successor title</h1>", {
        emitUpdate: true,
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(801);
    });
    vi.useRealTimers();
    await rig.flush();
    expect(
      outgoing.store
        .getState()
        .writeCommands.filter(
          (command) => command.intent.kind === "rename-artifact",
        ),
    ).toHaveLength(0);
    await act(async () => {
      await rig.poolServesAgain(3);
    });
    await waitFor(() => expect(rig.presentation().kind).toBe("ready"));
    const successor = rig.controller.readTabSnapshot(
      rig.epicId,
      rig.tabId,
    ).handle;
    if (successor === null) throw new Error("Expected successor session");
    await waitFor(() => {
      const renames = successor.store
        .getState()
        .writeCommands.filter(
          (command) => command.intent.kind === "rename-artifact",
        );
      expect(renames).toHaveLength(1);
      expect(renames[0].intent).toMatchObject({
        artifactId,
        title: "Synthetic successor title",
      });
    });
  });
});

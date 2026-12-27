/** A paste into an artifact is refused when the artifact was deleted, as the task's reader says. */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import type { ArtifactImagePreparation } from "@/hooks/artifacts/use-artifact-image-operations";
import { useArtifactImagePaste } from "@/hooks/artifacts/use-artifact-image-paste";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { ArtifactBodyHold } from "@/lib/epic-replica-reads";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { holdRegisteredArtifactPin } from "@/lib/registries/registered-artifact-pin";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { indexPinOf } from "@/stores/epics/artifact-index/artifact-index-store";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

const ARTIFACT_ID = "artifact-1";

const session = vi.hoisted(() => ({
  client: {
    getActiveHostId: () => "host-test",
    getRequestContextUserId: () => null,
    request: vi.fn((): Promise<unknown> =>
      Promise.resolve({ ok: false, reason: "missing" }),
    ),
  },
}));
const prepareBytes = vi.hoisted(() =>
  vi.fn(
    (_client: unknown, _bytes: Uint8Array): Promise<ArtifactImagePreparation> =>
      Promise.resolve({
        ok: true as const,
        operationId: "op-1",
        attachmentHash: "hash-1",
        mediaType: "image/png" as const,
        src: "images/hash-1.png",
      }),
  ),
);
const holdBody = vi.hoisted(() => vi.fn());
const realHold = vi.hoisted(() => ({
  current: null as
    | typeof import("@/lib/epic-replica-reads").holdArtifactBody
    | null,
}));

const commit = vi.hoisted(() => vi.fn());
const reportableErrorToast = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-test",
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => session.client,
}));
vi.mock(
  "@/hooks/artifacts/use-artifact-image-operations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/artifacts/use-artifact-image-operations")
    >()),
    useArtifactImageOperations: () => ({
      supported: true,
      prepareBytes,
      prepareRemote: vi.fn(),
      commit,
      abort: vi.fn(),
    }),
  }),
);
vi.mock("@/lib/epic-replica-reads", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epic-replica-reads")>();
  realHold.current = actual.holdArtifactBody;
  return { ...actual, holdArtifactBody: holdBody };
});
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: string[]) => Promise.resolve([...paths]),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));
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

function makeEditor(): Editor {
  const ydoc = new Y.Doc();
  return new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: ydoc,
      fragment: ydoc.getXmlFragment("default"),
      awareness: new Awareness(ydoc),
      user: deriveCollabUser({ userName: "P", email: "p@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
}

function tinyPngFile(): File {
  const bytes = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  return new File([bytes], "shot.png", { type: "image/png" });
}

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return <InIndexLaneTask>{props.children}</InIndexLaneTask>;
}

function renderPaste(editor: Editor) {
  return renderHook(
    () =>
      useArtifactImagePaste(editor, TASK_EPIC_ID, ARTIFACT_ID, {
        canInsert: () => true,
        subscribe: () => () => undefined,
      }),
    { wrapper: Wrapper },
  );
}

/** Something holds the artifact's pin, as an open tile does, and the lane has answered it. */
async function pinAnswered(): Promise<() => void> {
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  const index =
    getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
  if (index === null) throw new Error("no index session");
  const release = index.acquirePin(ARTIFACT_ID, "row");
  await waitFor(() =>
    expect(
      indexPinOf(index.store.getState(), ARTIFACT_ID)?.answer,
    ).toBeTruthy(),
  );
  return release;
}

function tombstoneInProjection(): void {
  const handle = getOpenEpicRegistry().peek(TASK_EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() =>
    handle.store.setState((state) => ({
      deletedArtifacts: {
        byId: {
          ...state.deletedArtifacts.byId,
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "spec",
            title: "Doc",
            deletedAt: "2026-12-04T00:00:00.000Z",
            status: null,
          },
        },
        allIds: [...state.deletedArtifacts.allIds, ARTIFACT_ID],
      },
    })),
  );
}

beforeEach(() => {
  resetIndexLaneTask();
  prepareBytes.mockClear();
  session.client.request.mockClear();
  holdBody.mockReset();
  commit.mockReset();
  // A server that tells missing bytes from bytes still arriving.
  recordNegotiatedHostManifest("host-test", {
    "epic.fetchArtifactAttachment": { major: 1, minor: 1 },
  });
  reportableErrorToast.mockClear();
});
afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  disposeIndexLaneTask();
});

describe("useArtifactImagePaste through the index lane", () => {
  it("does not refuse a pending image preparation on a stale deletion after the hold", async () => {
    holdBody.mockResolvedValue({
      fragment: new Y.XmlFragment(),
      release: vi.fn(),
    });
    commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.committed,
    );
    const prepareTook = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<ArtifactImagePreparation>();
    prepareBytes.mockImplementationOnce(() => {
      prepareTook.resolve();
      return prepared.promise;
    });
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const controller = getEpicSessionController();
    const editor = makeEditor();
    const { result } = renderHook(
      () =>
        useArtifactImagePaste(editor, TASK_EPIC_ID, ARTIFACT_ID, {
          canInsert: () => {
            const index = controller.readArtifactIndexSession(TASK_EPIC_ID);
            return (
              index !== null &&
              readArtifactPin(index, ARTIFACT_ID, "row").state === "live"
            );
          },
          subscribe: (listener) =>
            holdRegisteredArtifactPin(TASK_EPIC_ID, ARTIFACT_ID, listener),
        }),
      { wrapper: Wrapper },
    );
    const releaseTile = await pinAnswered();
    const index = controller.readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no active index");

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    await act(() => prepareTook.promise);
    onTheLane(() => lane.remove([markerOf(ARTIFACT_ID)]));
    await waitFor(() => {
      expect(readArtifactPin(index, ARTIFACT_ID, "row").state).toBe("deleted");
      expect(index.pinAnswerConfirmed(ARTIFACT_ID)).toBe(true);
    });
    onTheLane(() => lane.setIndexConfirmed(false));
    await waitFor(() =>
      expect(controller.readArtifactIndexSession(TASK_EPIC_ID)).toBeNull(),
    );
    const subscription = lane.session;
    const deliver = subscription.deliver.bind(subscription);
    const delayedPins: Parameters<typeof deliver>[0][] = [];
    vi.spyOn(subscription, "deliver").mockImplementation((frame) => {
      if (frame.kind === "pins") delayedPins.push(frame);
      else deliver(frame);
    });
    onTheLane(() => lane.upsert([entryOf(ARTIFACT_ID, {})]));
    onTheLane(() => lane.setIndexConfirmed(true));
    await waitFor(() =>
      expect(controller.readArtifactIndexSession(TASK_EPIC_ID)).toBe(index),
    );
    expect(readArtifactPin(index, ARTIFACT_ID, "row").state).toBe("deleted");
    expect(index.pinAnswerConfirmed(ARTIFACT_ID)).toBe(false);

    try {
      await act(async () => {
        prepared.resolve({
          ok: true,
          operationId: "op-1",
          attachmentHash: "hash-1",
          mediaType: "image/png",
          src: "images/hash-1.png",
        });
        await prepared.promise;
      });
      expect(reportableErrorToast).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();

      expect(delayedPins.length).toBeGreaterThan(0);
      act(() => {
        for (const frame of delayedPins.splice(0)) deliver(frame);
      });
      await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
      expect(prepareBytes).toHaveBeenCalledTimes(2);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    } finally {
      releaseTile();
      editor.destroy();
    }
  });

  it("refuses a paste into an artifact whose pin was answered deleted", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf(ARTIFACT_ID)]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await pinAnswered();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: "The artifact was deleted." }),
      expect.anything(),
    );
    expect(prepareBytes).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("pastes into a live artifact though the projection holds a tombstone for it", async () => {
    indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await pinAnswered();
    tombstoneInProjection();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(prepareBytes).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).not.toHaveBeenCalled();
    editor.destroy();
  });

  it("refuses by the projection's tombstone where the task has no index session", async () => {
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await waitFor(() =>
      expect(getOpenEpicRegistry().peek(TASK_EPIC_ID)).not.toBeNull(),
    );
    tombstoneInProjection();

    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalledTimes(1));
    expect(reportableErrorToast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ description: "The artifact was deleted." }),
      expect.anything(),
    );
    expect(prepareBytes).not.toHaveBeenCalled();
    editor.destroy();
  });
  it("keeps the artifact's pin while an image settles, so a deletion that arrives after every tile closed ends the settlement", async () => {
    holdBody.mockRejectedValue(new Error("the body is not available"));
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    // The first attempt failed; the settlement now waits to try again.
    await waitFor(() => expect(holdBody).toHaveBeenCalled());
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no index session");

    // The last tile showing the artifact closes; settling still holds its pin.
    releaseTile();
    expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).not.toBeNull();
    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    for (const call of reportableErrorToast.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ description: "The artifact was deleted." }),
      );
    }
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).toBeNull(),
    );
    editor.destroy();
  });
  it("gives up an attempt's wait for the body when the artifact's pin answers deleted: the lease is released at once, no commit is sent, and settling ends", async () => {
    const real = realHold.current;
    if (real === null) throw new Error("the real body hold is not available");
    holdBody.mockImplementation(real);
    const release = vi.fn();
    const acquire = vi.fn<OpenEpicState["acquireResidentArtifactBodyLease"]>(
      () => ({ release, resident: new Promise<void>(() => undefined) }),
    );
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    getOpenEpicRegistry()
      .peek(TASK_EPIC_ID)
      ?.store.setState({ acquireResidentArtifactBodyLease: acquire });
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    // The attempt is waiting for the body to arrive.
    await waitFor(() => expect(acquire).toHaveBeenCalledTimes(1));
    releaseTile();
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no index session");

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    for (const call of reportableErrorToast.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ description: "The artifact was deleted." }),
      );
    }
    expect(commit, "no commit after the deletion").not.toHaveBeenCalled();
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).toBeNull(),
    );
    editor.destroy();
  });

  it("does not ask for the body again to clean up after a deletion the index confirmed", async () => {
    holdBody.mockRejectedValue(new Error("the body is not available"));
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    await waitFor(() => expect(holdBody).toHaveBeenCalled());
    const asked = holdBody.mock.calls.length;
    releaseTile();

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    expect(holdBody, "no hold for the cleanup").toHaveBeenCalledTimes(asked);
    editor.destroy();
  });

  it("does not interrupt an attempt waiting for the body when the projection's tombstone arrives, where the task has no index session", async () => {
    commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.committed,
    );
    let grant: (hold: ArtifactBodyHold) => void = () => undefined;
    holdBody.mockReturnValue(
      new Promise<ArtifactBodyHold>((resolve) => {
        grant = resolve;
      }),
    );
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    await waitFor(() =>
      expect(getOpenEpicRegistry().peek(TASK_EPIC_ID)).not.toBeNull(),
    );
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    await waitFor(() => expect(holdBody).toHaveBeenCalledTimes(1));

    tombstoneInProjection();
    grant({ fragment: new Y.XmlFragment(), release: vi.fn() });

    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    editor.destroy();
  });

  it("does not wait for the body in a refusal's cleanup when the index confirmed the deletion before the probe, though its subscription ends during the probe", async () => {
    const real = realHold.current;
    if (real === null) throw new Error("the real body hold is not available");
    holdBody.mockImplementation(real);
    const acquire = vi.fn<OpenEpicState["acquireResidentArtifactBodyLease"]>(
      () => ({
        release: vi.fn(),
        resident: new Promise<void>(() => undefined),
      }),
    );
    let answerProbe: (answer: unknown) => void = () => undefined;
    session.client.request.mockReturnValueOnce(
      new Promise((resolve) => {
        answerProbe = resolve;
      }),
    );
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    getOpenEpicRegistry()
      .peek(TASK_EPIC_ID)
      ?.store.setState({ acquireResidentArtifactBodyLease: acquire });
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    await waitFor(() => expect(acquire).toHaveBeenCalledTimes(1));
    releaseTile();
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no index session");

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));
    // The cleanup is asking whether the picture's bytes are on the computer.
    await waitFor(() =>
      expect(session.client.request).toHaveBeenCalledWith(
        "epic.fetchArtifactAttachment",
        expect.objectContaining({ hash: "hash-1" }),
      ),
    );
    act(() => lane.session.drop());
    await waitFor(() =>
      expect(
        indexPinOf(index.store.getState(), ARTIFACT_ID)?.answer,
      ).toBeFalsy(),
    );
    answerProbe({ ok: false, reason: "missing" });

    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    for (const call of reportableErrorToast.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({ description: "The artifact was deleted." }),
      );
    }
    expect(acquire, "no body asked for to clean up").toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).toBeNull(),
    );
    editor.destroy();
  });

  it("gives up a refusal cleanup's wait for the body when the artifact's pin answers deleted during it", async () => {
    const real = realHold.current;
    if (real === null) throw new Error("the real body hold is not available");
    const attemptRelease = vi.fn();
    holdBody.mockImplementationOnce(() =>
      Promise.resolve({
        fragment: new Y.XmlFragment(),
        release: attemptRelease,
      }),
    );
    holdBody.mockImplementation(real);
    const cleanupRelease = vi.fn();
    const acquire = vi.fn<OpenEpicState["acquireResidentArtifactBodyLease"]>(
      () => ({
        release: cleanupRelease,
        resident: new Promise<void>(() => undefined),
      }),
    );
    const refusal = HostRpcError.fromWireEnvelope(
      {
        code: "FORBIDDEN",
        message: "This account may not edit this artifact.",
      },
      "finish-image-refused",
      "epic.finishArtifactImage",
    );
    markTargetAnswer(refusal);
    commit.mockRejectedValue(refusal);
    const lane = indexLaneWith([entryOf(ARTIFACT_ID, {})]);
    const editor = makeEditor();
    const { result } = renderPaste(editor);
    const releaseTile = await pinAnswered();
    getOpenEpicRegistry()
      .peek(TASK_EPIC_ID)
      ?.store.setState({ acquireResidentArtifactBodyLease: acquire });
    act(() => {
      result.current.paste.attachImageFiles([tinyPngFile()]);
    });
    // The Finish was refused as the picture's, and the cleanup waits for the body.
    await waitFor(() => expect(acquire).toHaveBeenCalledTimes(1));
    releaseTile();
    const index =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (index === null) throw new Error("no index session");
    expect(cleanupRelease).not.toHaveBeenCalled();

    act(() => lane.remove([markerOf(ARTIFACT_ID)]));

    await waitFor(() => expect(cleanupRelease).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(reportableErrorToast).toHaveBeenCalled());
    await waitFor(() =>
      expect(indexPinOf(index.store.getState(), ARTIFACT_ID)).toBeNull(),
    );
    expect(cleanupRelease).toHaveBeenCalledTimes(1);
    editor.destroy();
  });
});

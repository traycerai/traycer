import type { FileSaveViewer } from "@traycer-clients/shared/platform/runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { captureArtifactExportPeer } from "@/lib/artifacts/fresh-artifact-export";
import { installPdfCanvas } from "@/lib/artifacts/__tests__/pdf-canvas";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  matchMutation,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { unzipSync } from "fflate";
import type { TDocumentDefinitions } from "pdfmake/interfaces";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createFakeBridgePair,
  type FakeBridgePair,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import { fetchArtifactAttachmentRequestSchema } from "@traycer/protocol/host/epic/artifact-attachment";
import { buildScopedImageCacheKey } from "@/lib/attachments/image-blob-cache";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
} from "@/lib/attachments/transcript-image-bytes-store";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { useIndexArtifactExport } from "@/hooks/epic/use-index-artifact-export";
import { createFakeEpicIndexQuestions } from "@/lib/host/test-support/fake-epic-index-questions";
import {
  endFrame,
  entryFrame,
  PLAN_EPOCH,
  stampIndexExportStream,
  type FakeIndexExportStreamClient,
} from "@/lib/host/test-support/fake-index-export-stream-client";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { connectedIndexSession } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import {
  bodyUpdateWithText,
  createBodyObligationWorker,
  openBodyObligationStore,
  type BodyObligationWorker,
} from "@/stores/epics/open-epic/test-support/body-obligation-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  EMPTY_CHATS_SLICE,
  type ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const nativeSave = vi.hoisted(() =>
  vi.fn<
    typeof import("@/lib/files/save-blob-to-disk").saveBlobToDiskWithAdmission
  >((blob, name) => {
    saves.push(blob);
    saveNames.push(name);
    return Promise.resolve({ name, path: null });
  }),
);
const saveNames = vi.hoisted(() => [] as string[]);
const saves = vi.hoisted(() => [] as Blob[]);
const notify = vi.hoisted(() => vi.fn());
const success = vi.hoisted(() => vi.fn());
const createPdf = vi.hoisted(() =>
  vi.fn((_definition: TDocumentDefinitions) => ({
    getBlob: () => Promise.resolve(new Blob(["%PDF-mocked"])),
  })),
);
vi.mock("@/lib/runner-error-toast", () => ({ toastFromRunnerError: notify }));
vi.mock("@/lib/files/saved-file-toast", () => ({
  toastSavedFile: success,
}));
vi.mock("pdfmake/build/pdfmake", () => ({
  default: {
    addVirtualFileSystem: vi.fn(),
    createPdf,
  },
}));
vi.mock("pdfmake/build/vfs_fonts", () => ({
  "Roboto-Bold.ttf": "bold-font-data",
  "Roboto-Regular.ttf": "regular-font-data",
}));
vi.mock("@/lib/files/save-blob-to-disk", async (original) => ({
  ...(await original<typeof import("@/lib/files/save-blob-to-disk")>()),
  saveBlobToDiskWithAdmission: nativeSave,
}));

const ROOT = "root-spec";
const CHILD = "nested-spec";
const TASK = "epic-fresh-export";
const dispose: Array<() => void> = [];

afterEach(() => {
  for (const close of dispose.splice(0).reverse()) close();
  saves.length = 0;
  saveNames.length = 0;
  nativeSave.mockReset();
  createPdf.mockClear();
  notify.mockClear();
  success.mockClear();
  vi.useRealTimers();
});

function currentList(includeChild: boolean): ArtifactsSlice {
  const allIds = includeChild ? [ROOT, CHILD] : [ROOT];
  return {
    allIds,
    byId: Object.fromEntries(
      allIds.map((id) => [
        id,
        {
          id,
          kind: "spec" as const,
          title: id === ROOT ? "Plan" : "Detail",
          folderName: id,
          parentId: id === ROOT ? null : ROOT,
          artifactRoomId: null,
          createdAt: 1,
          updatedAt: 1,
          status: null,
          createdManually: true,
        },
      ]),
    ),
  };
}

function startOfBody(doc: Y.Doc, artifactId: string): Y.XmlText {
  const line = doc.getXmlFragment(artifactBodyFragmentName(artifactId)).get(0);
  const text = line instanceof Y.XmlElement ? line.get(0) : null;
  if (!(text instanceof Y.XmlText)) throw new Error("Expected the body text");
  return text;
}

type ListMode = "whole" | "paged";

async function exportRig(
  mode: ListMode,
  selection: {
    readonly includeNested: boolean;
    readonly hostHasNested: boolean;
  },
) {
  const { includeNested, hostHasNested } = selection;
  const pair = createFakeBridgePair("sync");
  const worker = createBodyObligationWorker(pair);
  const { handle } = openBodyObligationStore(pair, TASK);
  const { lane, session } = await connectedIndexSession(TASK);
  dispose.push(() => {
    session.dispose();
    handle.dispose();
    worker.destroy();
  });
  lane.upsert([
    entryOf(ROOT, { kind: "spec", title: "Plan" }),
    ...(includeNested
      ? [entryOf(CHILD, { kind: "spec", title: "Detail", parentId: ROOT })]
      : []),
  ]);
  lane.setIndexConfirmed(true);
  handle.store.setState({
    artifactRecordMode: WHOLE_LIST_MODE,
    artifactRecordDisplayMode: WHOLE_LIST_MODE,
    artifacts: currentList(false),
    tree: projectTreeSlice(currentList(false), EMPTY_CHATS_SLICE),
  });
  const refresh = vi.fn(() => {
    const artifacts = currentList(hostHasNested);
    handle.store.setState({
      artifacts,
      tree: projectTreeSlice(artifacts, EMPTY_CHATS_SLICE),
    });
    return Promise.resolve(true);
  });
  handle.store.setState({ refreshArtifactMembership: refresh });
  const queries = new QueryClient();
  const { hostClient } = createFakeEpicIndexQuestions(queries);
  const stream = stampIndexExportStream(handle, mockLocalHostEntry.hostId);
  const requestedIds = hostHasNested ? [ROOT, CHILD] : [ROOT];
  stream.servePlan([
    ...requestedIds.map((id) =>
      entryFrame({
        id,
        parentId: id === ROOT ? null : ROOT,
        title: id === ROOT ? "Plan" : "Detail",
        authorityEpoch: PLAN_EPOCH,
      }),
    ),
    endFrame({
      entries: requestedIds.length,
      skipped: 0,
      authorityEpoch: PLAN_EPOCH,
    }),
  ]);
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queries}>
      <EpicSessionHostClientContext.Provider value={hostClient}>
        <EpicSessionContext.Provider value={handle}>
          {children}
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>
  );
  const { result, unmount } = renderHook(
    () => ({
      full: useEpicExportArtifacts(),
      paged: useIndexArtifactExport(session),
    }),
    { wrapper },
  );
  dispose.push(() => {
    unmount();
    queries.clear();
  });
  const start = () => {
    if (mode === "whole") {
      result.current.full.mutate({
        artifacts: [{ id: ROOT, title: "Old title" }],
        format: "markdown",
        archive: includeNested,
        archiveTitle: includeNested ? "Old folder" : null,
        includeNested,
      });
    } else result.current.paged.startRow(ROOT, "markdown", includeNested);
  };
  const connection = (open: boolean) => {
    if (mode === "whole")
      handle.store.setState({
        recordsTransportStatus: open ? "open" : "reconnecting",
      });
    else lane.setIndexConfirmed(open);
  };
  return {
    pair,
    worker,
    handle,
    refresh,
    stream,
    start,
    hostClient,
    exportWhole: result.current.full.mutate,
    exportRow: result.current.paged.startRow,
    connection,
    changeAuthority: () => lane.changeAuthorityEpoch("replacement-epoch"),
    nextExportResult: () => {
      const result = Promise.withResolvers<"success" | "error">();
      const unsubscribe = queries.getMutationCache().subscribe((event) => {
        if (
          event.type !== "updated" ||
          !matchMutation(
            { mutationKey: epicMutationKeys.exportArtifacts(), exact: true },
            event.mutation,
          )
        )
          return;
        const { type } = event.action;
        if (type === "success" || type === "error") {
          unsubscribe();
          result.resolve(type);
        }
      });
      dispose.push(unsubscribe);
      return result.promise;
    },
    isPending: () =>
      mode === "whole"
        ? result.current.full.isPending
        : result.current.paged.isPending,
  };
}

async function savedText(archive: boolean): Promise<string> {
  await waitFor(() => expect(saves).toHaveLength(1));
  return readSavedText(archive);
}

async function readSavedText(archive: boolean): Promise<string> {
  expect(saves).toHaveLength(1);
  const bytes = new Uint8Array(await saves[0].arrayBuffer());
  const decoder = new TextDecoder();
  return archive
    ? Object.values(unzipSync(bytes))
        .map((content) => decoder.decode(content))
        .join("\n")
    : decoder.decode(bytes);
}

async function prepareExportEdit(
  rig: {
    readonly pair: FakeBridgePair;
    readonly handle: OpenEpicStoreHandle;
    readonly worker: BodyObligationWorker;
  },
  artifactId: string,
  initial: string,
) {
  const attachment = "edit-attachment";
  const docGuid = "edit-document";
  rig.worker.queueMaterialize({
    attachment,
    docGuid,
    update: bodyUpdateWithText(artifactId, initial),
    recordTarget: true,
  });
  rig.handle.projection.apply(
    {
      installedArm: "lanes",
      artifactRooms: {
        stateByArtifactId: { [artifactId]: "ready" },
        bodySyncingByArtifactId: {},
        attachmentByArtifactId: { [artifactId]: attachment },
        docGuidByArtifactId: { [artifactId]: docGuid },
      },
    },
    1,
  );
  const lease = rig.handle.store
    .getState()
    .acquireResidentArtifactBodyLease(artifactId, "immediate");
  dispose.push(lease.release);
  await lease.resident;
  const localDoc = rig.handle.store
    .getState()
    .getArtifactFragment(artifactId)?.doc;
  const hostDoc = rig.worker.targetsByAttachment.get(attachment);
  if (!localDoc || !hostDoc)
    throw new Error("Expected both copies of the body");
  const updateSent = Promise.withResolvers<void>();
  const unsubscribe = rig.pair.worker.subscribe((message) => {
    if (
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === "body/update"
    ) {
      unsubscribe();
      updateSent.resolve();
    }
  });
  dispose.push(unsubscribe);
  return {
    hostMarkdown: () => String(startOfBody(hostDoc, artifactId).toString()),
    type: (value: string) => {
      const text = startOfBody(localDoc, artifactId);
      text.insert(text.length, value);
    },
    deliver: () =>
      act(async () => {
        await updateSent.promise;
        expect(rig.worker.bodyUpdateCalls).toHaveLength(1);
        rig.worker.applyUpdateToTarget(0);
        rig.worker.respondBodyUpdate(0, {
          outcome: { kind: "queued", reason: "accepted by the worker" },
          admission: { kind: "worker-owned", dirtyRevision: 2 },
        });
        const cuts = rig.handle.readOwedBodyCuts?.(artifactId) ?? [];
        expect(cuts).toHaveLength(1);
        rig.handle.body.onBodyCutCoverage?.({
          docKey: artifactId,
          binding: cuts[0].binding,
          sequences: [cuts[0].sequence],
        });
      }),
  };
}

function exportObservedEdit(handle: OpenEpicStoreHandle, artifactId: string) {
  const read = handle.readBodyDelivery;
  if (read === undefined) throw new Error("Expected an edit delivery reader");
  const observed = Promise.withResolvers<void>();
  const spy = vi.spyOn(handle, "readBodyDelivery").mockImplementation((id) => {
    const delivery = read(id);
    if (id === artifactId && (delivery.owed || delivery.inFlight))
      observed.resolve();
    return delivery;
  });
  dispose.push(() => spy.mockRestore());
  return observed.promise;
}

it.each([
  ["whole", false],
  ["whole", true],
  ["paged", false],
  ["paged", true],
] as const)(
  "includes text typed just before a %s export (nested: %s)",
  async (mode, nested) => {
    const rig = await exportRig(mode, {
      includeNested: nested,
      hostHasNested: nested,
    });
    const artifactId = nested ? CHILD : ROOT;
    const edit = await prepareExportEdit(rig, artifactId, "Before");
    rig.stream.serveBodies(({ artifactId: id, emitDoc }) =>
      emitDoc(id === artifactId ? edit.hostMarkdown() : "Root"),
    );
    act(() => edit.type(" and typed just now"));
    expect(rig.handle.readBodyDelivery?.(artifactId).owed).toBe(true);
    const observed = exportObservedEdit(rig.handle, artifactId);
    const completed = rig.nextExportResult();
    act(() => rig.start());
    await act(() => observed);
    expect(rig.stream.bodies.map((read) => read.artifactId)).not.toContain(
      artifactId,
    );
    expect(saves).toHaveLength(0);
    await edit.deliver();
    expect(await act(() => completed)).toBe("success");
    expect(await readSavedText(nested)).toContain("Before and typed just now");
    if (mode === "whole") expect(rig.refresh).toHaveBeenCalledOnce();
  },
);

it.each(["removed", "html"] as const)(
  "counts a selected artifact once when it is %s after the whole-list refresh",
  async (change) => {
    const rig = await exportRig("whole", {
      includeNested: false,
      hostHasNested: false,
    });
    if (change === "html") {
      rig.refresh.mockImplementationOnce(() => {
        const { allIds, byId } = currentList(true);
        const artifacts: ArtifactsSlice = {
          allIds,
          byId: { ...byId, [CHILD]: { ...byId[CHILD], kind: "html" } },
        };
        rig.handle.store.setState({
          artifacts,
          tree: projectTreeSlice(artifacts, EMPTY_CHATS_SLICE),
        });
        return Promise.resolve(true);
      });
    }
    const warning = vi.spyOn(toast, "warning");
    dispose.push(() => warning.mockRestore());
    rig.stream.serveBodies((body) => body.emitDoc(body.artifactId));
    act(() =>
      rig.exportWhole({
        artifacts: [ROOT, CHILD, CHILD].map((id) => ({ id, title: id })),
        format: "markdown",
        archive: true,
        archiveTitle: "Selected",
        includeNested: false,
      }),
    );

    await waitFor(() =>
      expect(warning).toHaveBeenCalledWith("Exported 1 of 2 artifacts."),
    );
    expect(success).not.toHaveBeenCalled();
    const files = unzipSync(new Uint8Array(await saves[0].arrayBuffer()));
    expect(Object.keys(files)).toEqual(["Plan.md"]);
  },
);

it.each(["whole", "paged"] as const)(
  "saves only the root when a %s archive's new plan has no descendants",
  async (mode) => {
    const warning = vi.spyOn(toast, "warning");
    try {
      const rig = await exportRig(mode, {
        includeNested: true,
        hostHasNested: false,
      });
      rig.stream.serveBodies((body) => body.emitDoc("Latest plan"));
      act(rig.start);

      await waitFor(() => expect(saves).toHaveLength(1));
      const files = unzipSync(new Uint8Array(await saves[0].arrayBuffer()));
      expect(Object.keys(files)).toEqual(["Plan.md"]);
      expect(new TextDecoder().decode(files["Plan.md"])).toContain(
        "Latest plan",
      );
      expect(warning).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  },
);

it.each(["whole", "paged"] as const)(
  "restarts a %s export after a drop and reads the latest host body",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rig.stream.serveBodies((body) => {
      if (body.artifactId === ROOT) body.emitDoc("Before disconnect");
    });
    await act(async () => {
      rig.start();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.stream.bodies).toHaveLength(2);
    expect(rig.stream.bodies[0].closed).toBe(true);
    act(() => rig.connection(false));
    expect(saves).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();

    rig.stream.serveBodies((body) =>
      body.emitDoc(`Latest from another computer: ${body.artifactId}`),
    );
    await act(async () => {
      rig.connection(true);
      await vi.advanceTimersByTimeAsync(
        DEFAULT_TRANSPORT_RETRY_POLICY.initialDelayMs,
      );
    });
    vi.useRealTimers();
    const output = await savedText(true);
    expect(output).toContain(`Latest from another computer: ${ROOT}`);
    expect(output).toContain(`Latest from another computer: ${CHILD}`);
    expect(output).not.toContain("Before disconnect");
    if (mode === "whole") expect(rig.refresh).toHaveBeenCalledTimes(2);
    else expect(rig.stream.plans).toHaveLength(2);
  },
);

it.each(["whole", "paged"] as const)(
  "ends a %s export when reconnects only reread the same document",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    const warn = vi.spyOn(toast, "warning");
    dispose.push(() => warn.mockRestore());
    const { initialDelayMs } = DEFAULT_TRANSPORT_RETRY_POLICY;
    const reconnectAt = [10_000, UNARY_RESPONSE_TIMEOUT_MS - 300];
    const completed = rig.nextExportResult();
    let elapsedMs = 0;
    let rootReads = 0;
    rig.stream.serveBodies((body) => {
      if (body.artifactId === ROOT)
        body.emitDoc(`Plan body version ${String(++rootReads)}`);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      rig.start();
      await vi.advanceTimersByTimeAsync(0);
    });

    for (const dropAt of reconnectAt) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(dropAt - elapsedMs);
        rig.connection(false);
        await vi.advanceTimersByTimeAsync(0);
        rig.connection(true);
        await vi.advanceTimersByTimeAsync(initialDelayMs);
      });
      elapsedMs = dropAt + initialDelayMs;
    }
    expect(rootReads).toBe(3);
    expect(rig.stream.bodies).toHaveLength(6);
    const remaining = UNARY_RESPONSE_TIMEOUT_MS - elapsedMs;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(remaining - 1);
    });
    expect(saves).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(rig.stream.bodies.every((body) => body.closed)).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
    });
    expect(rig.stream.bodies).toHaveLength(6);
    vi.useRealTimers();

    expect(await act(() => completed)).toBe("success");
    expect(await readSavedText(true)).toBe("Plan body version 3");
    expect(warn).toHaveBeenCalledWith("Exported 1 of 2 artifacts.");
    expect(notify).not.toHaveBeenCalled();
  },
);

it.each(["whole", "paged"] as const)(
  "reports the existing failure after the %s export connection does not return",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    rig.stream.serveBodies((body) => {
      if (body.artifactId === ROOT) body.emitDoc("Before disconnect");
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      rig.start();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.stream.bodies).toHaveLength(2);
    expect(rig.stream.bodies[0].closed).toBe(true);
    await act(async () => {
      rig.connection(false);
      await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS - 1);
    });
    expect(notify).not.toHaveBeenCalled();
    expect(saves).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(notify).toHaveBeenCalledWith(
      expect.anything(),
      "Failed to export artifacts",
    );
    expect(saves).toHaveLength(0);
  },
);

it.each(["whole", "paged"] as const)(
  "keeps the readable part of a %s archive at the deadline",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    const warn = vi.spyOn(toast, "warning");
    dispose.push(() => warn.mockRestore());
    rig.stream.serveBodies((body) => {
      if (body.artifactId === ROOT)
        body.emitUnavailable("bodyUnavailable", false);
      else body.emitDoc("The readable child");
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      rig.start();
      await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS - 1);
    });
    expect(rig.stream.bodies.map((body) => body.closed)).toEqual([false, true]);
    expect(saves).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    vi.useRealTimers();

    expect(await savedText(true)).toContain("The readable child");
    expect(
      Object.keys(unzipSync(new Uint8Array(await saves[0].arrayBuffer()))),
    ).toEqual(["Plan/Detail.md"]);
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith("Exported 1 of 2 artifacts."),
    );
    expect(notify).not.toHaveBeenCalled();
  },
);

it.each([
  { outcome: "saved", sameViewer: false },
  { outcome: "failed", sameViewer: false },
  { outcome: "saved", sameViewer: true },
] as const)(
  "reports a $outcome whole-list export only for its initiating viewer (same viewer: $sameViewer)",
  async ({ outcome, sameViewer }) => {
    const previousProfile = useAuthStore.getState().profile;
    const profile = {
      userId: "export-owner",
      userName: "Viewer",
      email: "viewer@example.com",
    };
    useAuthStore.setState({ profile });
    dispose.push(() => useAuthStore.setState({ profile: previousProfile }));
    const rig = await exportRig("whole", {
      includeNested: false,
      hostHasNested: false,
    });
    rig.stream.serveBodies(({ emitDoc }) => emitDoc("Exported text"));
    const requested = Promise.withResolvers<void>();
    const result = Promise.withResolvers<{ name: string; path: string }>();
    nativeSave.mockImplementationOnce(() => {
      requested.resolve();
      return result.promise;
    });
    const file = {
      name: "Private title.md",
      path: "/exports/Private title.md",
    };
    const completed = rig.nextExportResult();
    act(() => rig.start());
    await act(() => requested.promise);
    act(() => {
      useAuthStore.setState({
        profile: sameViewer
          ? { ...profile, userName: "Updated Viewer" }
          : { ...profile, userId: "other-viewer" },
      });
      if (outcome === "saved") result.resolve(file);
      else result.reject(new Error("Could not save Private title.md"));
    });

    expect(await act(() => completed)).toBe(
      outcome === "saved" ? "success" : "error",
    );
    if (sameViewer) {
      expect(success).toHaveBeenCalledExactlyOnceWith(
        file,
        expect.any(Function),
        null,
        "save",
      );
    } else {
      expect(success).not.toHaveBeenCalled();
    }
    expect(notify).not.toHaveBeenCalled();
  },
);

it("shows no notification when the native save of a partial export is cancelled", async () => {
  const previousProfile = useAuthStore.getState().profile;
  const profile = {
    userId: "export-owner",
    userName: "Viewer",
    email: "viewer@example.com",
  };
  useAuthStore.setState({ profile });
  dispose.push(() => useAuthStore.setState({ profile: previousProfile }));
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const warn = vi.spyOn(toast, "warning");
  dispose.push(() => warn.mockRestore());
  serveArchivePlan(rig.stream, [
    { id: ROOT, title: "Plan", hasSavedText: true },
    { id: CHILD, title: "Detail", hasSavedText: false },
  ]);
  rig.stream.serveBodies((body) => body.emitDoc("The parent document"));
  const requested = Promise.withResolvers<FileSaveViewer>();
  const saved = Promise.withResolvers<null>();
  nativeSave.mockImplementationOnce((_blob, _name, _host, admission) => {
    if (admission?.viewer === undefined)
      throw new Error("Expected an export viewer");
    requested.resolve(admission.viewer);
    return saved.promise;
  });

  const completed = rig.nextExportResult();
  act(() => rig.start());
  const viewer = await act(() => requested.promise);
  expect(viewer.userId).toBe(profile.userId);
  expect(viewer.isCurrent()).toBe(true);
  act(() => {
    useAuthStore.setState({ profile: { ...profile, userId: "other-viewer" } });
    useAuthStore.setState({ profile });
    saved.resolve(null);
  });
  expect(viewer.isCurrent()).toBe(false);
  expect(await act(() => completed)).toBe("success");

  expect(nativeSave).toHaveBeenCalledExactlyOnceWith(
    expect.any(Blob),
    "Plan.zip",
    null,
    expect.objectContaining({ viewer }),
  );
  expect(warn).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("skips the unsaved archive entry and writes an empty saved document and an unflagged one", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const warn = vi.spyOn(toast, "warning");
  dispose.push(() => warn.mockRestore());
  serveArchivePlan(rig.stream, [
    { id: ROOT, title: "Plan", hasSavedText: true },
    { id: CHILD, title: "Detail", hasSavedText: false },
    { id: "other", title: "Other" },
  ]);
  rig.stream.serveBodies((body) => {
    body.emitDoc(body.artifactId === ROOT ? "" : "The other document");
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });

  const file = saves[0];
  expect(file).toBeDefined();
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()));
  expect(Object.keys(archive)).toEqual(["Plan/Plan.md", "Plan/Other.md"]);
  expect(archive["Plan/Plan.md"]).toHaveLength(0);
  expect(new TextDecoder().decode(archive["Plan/Other.md"])).toBe(
    "The other document",
  );
  expect(rig.stream.bodies.map(({ artifactId }) => artifactId)).toEqual([
    ROOT,
    "other",
  ]);
  expect(warn).toHaveBeenCalledWith("Exported 2 of 3 artifacts.");
  expect(notify).not.toHaveBeenCalled();
});

it.each([
  "before the plan request",
  "while the plan is open",
  "after the plan answer",
] as const)(
  "exports the first edit to an unsaved artifact when it starts %s",
  async (timing) => {
    const rig = await exportRig("paged", {
      includeNested: false,
      hostHasNested: false,
    });
    const edit = await prepareExportEdit(rig, ROOT, "");
    const typed = "The first local text";
    rig.stream.servePlan([]);
    rig.stream.serveBodies(({ emitDoc }) => emitDoc(edit.hostMarkdown()));

    const completed = rig.nextExportResult();
    act(() => {
      if (timing === "before the plan request") edit.type(typed);
      rig.start();
    });
    const plan = await act(() => rig.stream.firstPlan);
    const entry = entryFrame({
      id: ROOT,
      title: "Plan",
      parentId: null,
      authorityEpoch: PLAN_EPOCH,
      hasSavedText: false,
    });
    if (timing === "while the plan is open") act(() => edit.type(typed));
    if (timing !== "after the plan answer") {
      expect(rig.handle.readBodyDelivery?.(ROOT).owed).toBe(true);
      await edit.deliver();
      expect(rig.handle.readBodyDelivery?.(ROOT).owed).toBe(false);
      expect(rig.stream.bodies).toHaveLength(0);
    }
    act(() => {
      plan.play([entry]);
      plan.emit(
        endFrame({ entries: 1, skipped: 0, authorityEpoch: PLAN_EPOCH }),
      );
      if (timing === "after the plan answer") edit.type(typed);
    });
    if (timing === "after the plan answer") {
      expect(rig.handle.readBodyDelivery?.(ROOT).owed).toBe(true);
      await act(() => exportObservedEdit(rig.handle, ROOT));
      expect(rig.stream.bodies.map((read) => read.artifactId)).not.toContain(
        ROOT,
      );
      await edit.deliver();
    }
    expect(await act(() => completed)).toBe("success");
    expect(rig.stream.bodies.map(({ artifactId }) => artifactId)).toEqual([
      ROOT,
    ]);
    expect(await readSavedText(false)).toContain(typed);
    expect(notify).not.toHaveBeenCalled();
  },
);

it("exports after a plan keeps making progress beyond the original idle deadline", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  rig.stream.servePlan([]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const completed = rig.nextExportResult();
  act(() => rig.start());
  const plan = await act(() => rig.stream.firstPlan);
  const interval = UNARY_RESPONSE_TIMEOUT_MS / 2;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(interval);
    plan.play([
      entryFrame({
        id: ROOT,
        title: "Plan",
        parentId: null,
        authorityEpoch: PLAN_EPOCH,
      }),
    ]);
    await vi.advanceTimersByTimeAsync(interval);
    plan.play([
      entryFrame({
        id: CHILD,
        title: "Detail",
        parentId: ROOT,
        authorityEpoch: PLAN_EPOCH,
      }),
    ]);
  });
  expect(plan.closed).toBe(false);
  expect(rig.stream.bodies).toHaveLength(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(interval);
    plan.emit(endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }));
  });
  expect(await act(() => completed)).toBe("success");
  const exported = await readSavedText(true);
  expect(exported).toContain(ROOT);
  expect(exported).toContain(CHILD);
});

it("warns about text saved by a second window after the entry and includes it in a fresh export", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const warn = vi.spyOn(toast, "warning");
  dispose.push(() => warn.mockRestore());
  const pair = createFakeBridgePair("sync");
  const worker = createBodyObligationWorker(pair);
  const { handle } = openBodyObligationStore(pair, TASK);
  dispose.push(() => {
    handle.dispose();
    worker.destroy();
  });
  const edit = await prepareExportEdit({ pair, handle, worker }, CHILD, "");
  const typed = "The first text saved in the other window";
  rig.stream.servePlan([]);
  rig.stream.serveBodies(({ artifactId, emitDoc }) => {
    emitDoc(artifactId === CHILD ? edit.hostMarkdown() : "The parent document");
  });

  const firstCompleted = rig.nextExportResult();
  act(() => {
    edit.type(typed);
    rig.start();
  });
  const plan = await act(() => rig.stream.firstPlan);
  expect(handle.readBodyDelivery?.(CHILD).owed).toBe(true);
  expect(rig.handle.readBodyDelivery?.(CHILD).owed).toBe(false);
  act(() => {
    plan.play([
      entryFrame({
        id: ROOT,
        title: "Plan",
        parentId: null,
        authorityEpoch: PLAN_EPOCH,
        hasSavedText: true,
      }),
      entryFrame({
        id: CHILD,
        title: "Detail",
        parentId: ROOT,
        authorityEpoch: PLAN_EPOCH,
        hasSavedText: false,
      }),
    ]);
  });

  await edit.deliver();
  expect(handle.readBodyDelivery?.(CHILD).owed).toBe(false);
  expect(edit.hostMarkdown()).toContain(typed);
  act(() => {
    plan.emit(endFrame({ entries: 2, skipped: 0, authorityEpoch: PLAN_EPOCH }));
  });

  expect(await act(() => firstCompleted)).toBe("success");
  const firstExport = await readSavedText(true);
  expect(firstExport).toContain("The parent document");
  expect(firstExport).not.toContain(typed);
  expect(rig.stream.bodies.map(({ artifactId }) => artifactId)).toEqual([ROOT]);
  expect(warn).toHaveBeenCalledWith("Exported 1 of 2 artifacts.");

  saves.length = 0;
  warn.mockClear();
  serveArchivePlan(rig.stream, [
    { id: ROOT, title: "Plan", hasSavedText: true },
    { id: CHILD, title: "Detail", hasSavedText: true },
  ]);
  const secondCompleted = rig.nextExportResult();
  act(() => rig.start());

  expect(await act(() => secondCompleted)).toBe("success");
  expect(await readSavedText(true)).toContain(typed);
  expect(rig.stream.plans).toHaveLength(2);
  expect(rig.stream.bodies.map(({ artifactId }) => artifactId)).toEqual([
    ROOT,
    ROOT,
    CHILD,
  ]);
  expect(warn).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("uses the existing failure when the only artifact has no saved text", async () => {
  const rig = await exportRig("paged", {
    includeNested: false,
    hostHasNested: false,
  });
  serveArchivePlan(rig.stream, [
    { id: ROOT, title: "Plan", hasSavedText: false },
  ]);
  const readDelivery = vi.spyOn(rig.handle, "readBodyDelivery");
  dispose.push(() => readDelivery.mockRestore());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });

  expect(notify).toHaveBeenCalledWith(
    new Error("No artifacts could be exported."),
    "Failed to export artifacts",
  );
  expect(readDelivery).toHaveBeenCalledWith(ROOT);
  expect(rig.stream.bodies).toHaveLength(0);
  expect(saves).toHaveLength(0);
});

function serveArchivePlan(
  stream: FakeIndexExportStreamClient,
  entries: readonly { id: string; title: string; hasSavedText?: boolean }[],
): void {
  stream.servePlan([
    ...entries.map((entry) =>
      entryFrame({
        ...entry,
        parentId: entry.id === ROOT ? null : ROOT,
        authorityEpoch: PLAN_EPOCH,
      }),
    ),
    endFrame({
      entries: entries.length,
      skipped: 0,
      authorityEpoch: PLAN_EPOCH,
    }),
  ]);
}

it("exports later readable entries and recovers all five bodies that start unavailable", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const entries = [
    { id: ROOT, title: "Plan" },
    ...Array.from({ length: 4 }, (_, index) => ({
      id: `section-${index + 1}`,
      title: `Section ${index + 1}`,
    })),
    { id: "appendix", title: "Appendix" },
  ];
  serveArchivePlan(rig.stream, entries);
  let bodiesReady = false;
  rig.stream.serveBodies((body) => {
    if (bodiesReady || body.artifactId === "appendix") {
      body.emitDoc(`Body of ${body.artifactId}`);
    } else {
      body.emitUnavailable("bodyUnavailable", false);
    }
  });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(new Set(rig.stream.bodies.map((body) => body.artifactId))).toEqual(
    new Set(entries.map((entry) => entry.id)),
  );
  const waiting = rig.stream.bodies.filter((body) => !body.closed);
  expect(waiting.map((body) => body.artifactId)).toEqual([ROOT, "section-1"]);
  expect(saves).toHaveLength(0);
  await act(async () => {
    bodiesReady = true;
    for (const body of waiting) body.emitDoc(`Body of ${body.artifactId}`);
    await vi.advanceTimersByTimeAsync(0);
  });
  vi.useRealTimers();

  expect(await savedText(true)).toContain("Body of appendix");
  const archive = unzipSync(new Uint8Array(await saves[0].arrayBuffer()));
  expect(Object.keys(archive)).toHaveLength(entries.length);
  const decoder = new TextDecoder();
  for (const { id, title } of entries.slice(1)) {
    expect(decoder.decode(archive[`Plan/${title}.md`])).toContain(
      `Body of ${id}`,
    );
  }
  expect(rig.stream.bodies.every((body) => body.closed)).toBe(true);
  expect(notify).not.toHaveBeenCalled();
});

it.each(["whole", "paged"] as const)(
  "exports a hosted PNG and describes a missing attachment in a %s PDF",
  async (mode) => {
    const canvas = installPdfCanvas();
    const rig = await exportRig(mode, {
      includeNested: false,
      hostHasNested: false,
    });
    const original = canvas.createCanvas(2, 2);
    original.getContext("2d").fillRect(0, 0, 1, 1);
    const png = original.toDataURL("image/png").split(",")[1];
    const foundHash = "a".repeat(64);
    const missingHash = "b".repeat(64);
    const remoteHash = "c".repeat(64);
    const doc = new Y.Doc();
    dispose.push(() => doc.destroy());
    const fragment = doc.getXmlFragment(artifactBodyFragmentName(ROOT));
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.push([new Y.XmlText("Overview")]);
    fragment.push([paragraph]);
    for (const [hash, alt] of [
      [foundHash, "Found diagram"],
      [missingHash, "Missing diagram"],
      [remoteHash, "Remote diagram"],
    ]) {
      const node = new Y.XmlElement("image");
      node.setAttribute("attachmentHash", hash);
      node.setAttribute("mediaType", "image/png");
      node.setAttribute("alt", alt);
      node.setAttribute(
        "src",
        hash === remoteHash
          ? "https://example.test/signed.png?key=secret"
          : `images/${hash}.png`,
      );
      fragment.push([node]);
    }
    const request = vi
      .spyOn(rig.hostClient, "requestForWithSignal")
      .mockImplementation((_entry, method, params) => {
        if (method !== "epic.fetchArtifactAttachment") {
          throw new Error(`Unexpected RPC ${method}`);
        }
        const { hash } = fetchArtifactAttachmentRequestSchema.parse(params);
        if (mode === "paged" && hash === missingHash)
          throw new Error("Computer offline");
        return Promise.resolve(
          hash === foundHash
            ? ({ ok: true, bytesBase64: png, mediaType: "image/png" } as const)
            : ({ ok: false, reason: "missing" } as const),
        );
      });
    dispose.push(() => request.mockRestore());
    rig.stream.serveBodies((body) => {
      body.emitDoc("");
      body.emitUpdate(Y.encodeStateAsUpdate(doc));
    });

    act(() =>
      mode === "paged"
        ? rig.exportRow(ROOT, "pdf", false)
        : rig.exportWhole({
            artifacts: [{ id: ROOT, title: "Plan" }],
            format: "pdf",
            archive: false,
            archiveTitle: null,
            includeNested: false,
          }),
    );
    await waitFor(() => expect(saves).toHaveLength(1));

    const [[definition]] = createPdf.mock.calls;
    const content = JSON.stringify(definition.content);
    expect(content).toContain("Overview");
    expect(content).toContain("Missing diagram");
    expect(content).toContain("Remote diagram");
    expect(content).not.toMatch(/example\.test|signed\.png|secret/);
    expect(request).toHaveBeenCalledTimes(2);
    expect(content).not.toContain("Found diagram");
    expect(content).toContain(`data:image/png;base64,${png}`);
    for (const hash of [foundHash, missingHash]) {
      expect
        .soft(request)
        .toHaveBeenCalledWith(
          expect.objectContaining({ hostId: mockLocalHostEntry.hostId }),
          "epic.fetchArtifactAttachment",
          { epicId: TASK, artifactId: ROOT, hash },
          expect.any(AbortSignal),
        );
    }
  },
);

it("uses a cached transcript image after a full attachment RPC budget", async () => {
  const canvas = installPdfCanvas();
  const png = canvas.createCanvas(2, 2).toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(png), (character) =>
    character.charCodeAt(0),
  );
  const slowHash = "d".repeat(64);
  const cachedHash = "e".repeat(64);
  const rig = await exportRig("whole", {
    includeNested: false,
    hostHasNested: false,
  });
  const backend = createMemoryTranscriptImageBytesBackend();
  const scopeKey = JSON.stringify([
    "epic-attachment",
    mockLocalHostEntry.hostId,
    TASK,
    ROOT,
  ]);
  await backend.set(buildScopedImageCacheKey(scopeKey, cachedHash), {
    bytes,
    mediaType: "image/png",
    accessedAt: Date.now(),
  });
  const get = backend.get.bind(backend);
  const started = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<void>();
  backend.get = async (key) => {
    const cached = await get(key);
    if (cached) {
      lookup.resolve();
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    return cached;
  };
  installTranscriptImageBytesBackend(backend);
  dispose.push(() => installTranscriptImageBytesBackend(null));
  const request = vi
    .spyOn(rig.hostClient, "requestForWithSignal")
    .mockImplementation(() => {
      started.resolve();
      return new Promise<never>(() => undefined);
    });
  dispose.push(() => request.mockRestore());
  const peer = captureArtifactExportPeer(rig.handle, rig.hostClient);
  if (!peer) throw new Error("Missing export peer");
  const read = peer.imageReader(new AbortController().signal);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const slow = expect(read(ROOT, slowHash)).rejects.toMatchObject({
    name: "TimeoutError",
  });
  await started.promise;
  await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
  await slow;
  const hit = expect(read(ROOT, cachedHash)).resolves.toEqual({
    bytes,
    mediaType: "image/png",
  });
  await lookup.promise;
  await vi.advanceTimersByTimeAsync(10);
  await hit;
  expect(request).toHaveBeenCalledTimes(1);
});

it("exports recovered overflow bodies while the first two waits stay parked", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const stuck = ["stuck-1", "stuck-2"];
  const late = ["late-1", "late-2", "late-3"];
  serveArchivePlan(
    rig.stream,
    [ROOT, ...stuck, ...late].map((id) => ({
      id,
      title: id === ROOT ? "Plan" : id,
    })),
  );
  let recovered = false;
  rig.stream.serveBodies((body) => {
    if (
      body.artifactId === ROOT ||
      (recovered && late.includes(body.artifactId))
    )
      body.emitDoc(`Body of ${body.artifactId}`);
    else body.emitUnavailable("bodyUnavailable", false);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });
  const opened = rig.stream.bodies.length;
  await act(async () => {
    recovered = true;
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(
    rig.stream.bodies.slice(opened).map((body) => body.artifactId),
  ).toEqual(late);
  expect(
    rig.stream.bodies
      .filter((body) => !body.closed)
      .map((body) => body.artifactId),
  ).toEqual(stuck);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
  });
  vi.useRealTimers();

  expect(await savedText(true)).toContain("Body of late-3");
  const paths = Object.keys(
    unzipSync(new Uint8Array(await saves[0].arrayBuffer())),
  );
  expect(paths).toHaveLength(4);
  expect(paths).toEqual(
    expect.arrayContaining(late.map((id) => `Plan/${id}.md`)),
  );
  expect(rig.stream.bodies.every((body) => body.closed)).toBe(true);
});

it("reopens only enough waiting bodies to refill each freed place", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  const entries = [
    { id: ROOT, title: "Plan" },
    ...Array.from({ length: 19 }, (_, i) => ({
      id: `child-${i}`,
      title: `Child ${i}`,
    })),
  ];
  serveArchivePlan(rig.stream, entries);
  rig.stream.serveBodies((body) =>
    body.emitUnavailable("bodyUnavailable", false),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });
  for (let recovered = 0; recovered < entries.length; recovered++) {
    const waiting = rig.stream.bodies.find((body) => !body.closed);
    if (waiting === undefined) throw new Error("Expected a parked body");
    await act(async () => {
      waiting.emitDoc(`Body of ${waiting.artifactId}`);
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  vi.useRealTimers();

  expect(await savedText(true)).toContain("Body of child-18");
  expect(rig.stream.bodies.length).toBeLessThanOrEqual(62);
});

it.each(["whole", "paged"] as const)(
  "fails a %s archive with no readable texts by the deadline",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    rig.stream.serveBodies((body) => {
      body.emitUnavailable("bodyUnavailable", false);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      rig.start();
      await vi.advanceTimersByTimeAsync(UNARY_RESPONSE_TIMEOUT_MS);
    });

    expect(notify).toHaveBeenCalledWith(
      expect.anything(),
      "Failed to export artifacts",
    );
    expect(saves).toHaveLength(0);
    expect(rig.stream.bodies.map((body) => body.closed)).toEqual([true, true]);
  },
);

it("closes parked subscriptions when the serving computer changes", async () => {
  const rig = await exportRig("paged", {
    includeNested: true,
    hostHasNested: true,
  });
  rig.stream.serveBodies((body) =>
    body.emitUnavailable("bodyUnavailable", false),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => {
    rig.start();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(rig.stream.bodies.map((body) => body.closed)).toEqual([false, false]);

  await act(async () => {
    rig.changeAuthority();
    await vi.advanceTimersByTimeAsync(0);
  });

  expect(rig.stream.bodies.map((body) => body.closed)).toEqual([true, true]);
  expect(saves).toHaveLength(0);
});

it.each(["whole", "paged"] as const)(
  "waits for the syncing %s body before it saves",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    rig.stream.serveBodies(() => undefined);
    act(() => rig.start());
    await waitFor(() => expect(rig.stream.bodies).toHaveLength(2));
    const root = rig.stream.bodies[0];
    const editing = new Y.Doc();
    dispose.push(() => editing.destroy());
    act(() => {
      if (mode === "paged") root.emitSync("syncing");
      Y.applyUpdate(editing, root.emitDoc("Cached body"));
      if (mode === "whole") root.emitSync("syncing");
    });
    await waitFor(() => expect(root.pongSent).toBe(true));
    expect(root.closed).toBe(false);
    expect(saves).toHaveLength(0);

    act(() => {
      const prior = Y.encodeStateVector(editing);
      startOfBody(editing, ROOT).insert(0, "Current ");
      root.emitUpdate(Y.encodeStateAsUpdate(editing, prior));
      root.emitSync("synced");
    });
    rig.stream.bodies[1].emitDoc("Child body");
    expect(await savedText(true)).toContain("Current Cached body");
  },
);

it.each(["whole", "paged"] as const)(
  "waits for the outcome of a pending move before planning the %s export",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: true,
      hostHasNested: true,
    });
    rig.handle.store.setState({
      writeCommands: [
        {
          commandId: "pending-move",
          state: "pending",
          intent: {
            kind: "reparent-artifact",
            artifactId: CHILD,
            parentId: null,
          },
          delivery: "sending",
          issuedAtMs: 0,
          attempts: 1,
          expectedEntityVersion: null,
          resolution: null,
        },
      ],
    });
    rig.stream.serveBodies((body) => body.emitDoc(body.artifactId));
    act(() => rig.start());
    await waitFor(() => expect(rig.isPending()).toBe(true));
    expect(rig.refresh).not.toHaveBeenCalled();
    expect(rig.stream.plans).toHaveLength(0);
    expect(rig.stream.bodies).toHaveLength(0);

    act(() => rig.handle.store.setState({ writeCommands: [] }));
    expect(await savedText(true)).toContain(CHILD);
  },
);

it.each(["whole", "paged"] as const)(
  "waits through a nonterminal unavailable %s body",
  async (mode) => {
    const rig = await exportRig(mode, {
      includeNested: false,
      hostHasNested: false,
    });
    rig.stream.serveBodies(() => undefined);
    act(() => rig.start());
    await waitFor(() => expect(rig.stream.bodies).toHaveLength(1));
    const body = rig.stream.bodies[0];
    act(() => body.emitUnavailable("bodyUnavailable", false));
    expect(body.closed).toBe(false);
    expect(notify).not.toHaveBeenCalled();
    body.emitDoc("Now available");
    expect(await savedText(false)).toContain("Now available");
  },
);

it.each([
  { mode: "whole", nested: true, expected: /plan.*\.zip$/i },
  { mode: "paged", nested: false, expected: /plan.*\.md$/i },
] as const)(
  "names the $mode export from the same host read",
  async ({ mode, nested, expected }) => {
    const rig = await exportRig(mode, {
      includeNested: nested,
      hostHasNested: nested,
    });
    rig.stream.serveBodies((body) => body.emitDoc(body.artifactId));
    act(() => rig.start());
    await savedText(nested);
    expect(saveNames[0]).toMatch(expected);
  },
);

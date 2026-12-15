import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import type {
  OpenViewConfirmation,
  OpenViewRequest,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import { FileArtifactVersionPicker } from "@/components/epic-canvas/renderers/file-artifact-version-picker";
import { FileArtifactViewer } from "@/components/epic-canvas/renderers/file-artifact-viewer";
import { FileTextPreview } from "@/components/epic-canvas/renderers/file-text-preview";
import {
  abandonTaskOpen,
  commitOpeningPane,
  selectRoute,
} from "@/lib/perf/task-open";
import { OpeningSlot } from "../opening-slot";
import type { PanePreparation, SelectedPaneProps } from "../selected-pane";
import type { PaneInputs } from "../pane-attempt";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { visibleOpeningChatRow } from "@/components/chat/chat-opening-paint";
import { appLogger } from "@/lib/logger";

const EPIC_ID = "epic-reader-actions";
const HOST_ID = "host-reader-actions";
const ARTIFACT_ID = "file-reader-actions";
const INSTANCE_ID = "instance-reader-actions";
const SUBSCRIBER_ID = "subscriber-reader-actions";
const BINDING = {
  attemptId: "attempt-reader-actions",
  viewId: "view-reader-actions",
};
const VERSION_ONE: FileArtifactVersion = {
  id: "1".repeat(64),
  versionNumber: 1,
  capturedAt: Date.UTC(2026, 0, 1),
  object: { sha256: "a".repeat(64), byteLength: 5, mediaType: "text/plain" },
};
const VERSION_TWO: FileArtifactVersion = {
  id: "2".repeat(64),
  versionNumber: 2,
  capturedAt: Date.UTC(2026, 1, 1),
  object: { sha256: "b".repeat(64), byteLength: 5, mediaType: "text/plain" },
};
const LIVE_OBJECT: ArtifactObjectRef = {
  ...VERSION_TWO.object,
  status: "published",
};

const mocks = vi.hoisted(() => ({
  download: vi.fn<(...args: unknown[]) => Promise<null>>(),
  writeGestures: [] as Array<symbol | null>,
  pickedVersions: [] as Array<FileArtifactVersion | null>,
  externalDropFileCounts: [] as number[],
  externalPointerDowns: 0,
  readBlob: vi.fn(() =>
    Promise.reject(new Error("Unexpected ordinary file read")),
  ),
  readPrefix: vi.fn(() =>
    Promise.reject(new Error("Unexpected ordinary file preview read")),
  ),
}));

const paintWhenFixture: {
  occluded: boolean;
  replaceRow: (() => void) | null;
  cancel: (() => void) | null;
} = { occluded: true, replaceRow: null, cancel: null };
let previousElementFromPoint: PropertyDescriptor | undefined;

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/lib/history-navigation/use-history-nav-state", () => ({
  useHistoryNavState: () => ({ canGoBack: false }),
}));

vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-reader-actions",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: undefined,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/files/use-blob-object-url", () => ({
  useBlobObjectUrl: () => "blob:reader-actions",
}));
vi.mock("@/lib/files/read-artifact-blob", () => ({
  readArtifactBlob: mocks.readBlob,
  readArtifactBlobPrefix: mocks.readPrefix,
}));
vi.mock("@/lib/files/save-blob-to-disk", async (load) => {
  const actual = await load<typeof import("@/lib/files/save-blob-to-disk")>();
  return { ...actual, downloadBlobToDevice: mocks.download };
});
vi.mock("@/lib/host-error-toast", () => ({
  showHostUpdateNeededForGesture: vi.fn(),
}));
vi.mock("@/lib/host/session-connectivity", () => ({
  redialHostForRetry: vi.fn(),
}));

function fileNode(): EpicArtifactRef {
  return {
    id: ARTIFACT_ID,
    instanceId: INSTANCE_ID,
    type: "file",
    name: "readme.txt",
    hostId: HOST_ID,
  };
}

function request(): OpenViewRequest {
  return {
    epicId: EPIC_ID,
    environmentId: null,
    hostId: HOST_ID,
    home: { kind: "local", hostId: HOST_ID, generation: 1 },
    windowId: "window-reader-actions",
    paneId: INSTANCE_ID,
    generation: 1,
    resource: { kind: "artifact", artifactId: ARTIFACT_ID, target: null },
    preview: null,
  };
}

function cut() {
  return {
    revision: "revision-reader-actions",
    anchor: "block-reader-actions",
    window: 0,
    empty: false,
  };
}

function confirmation(): OpenViewConfirmation {
  return {
    kind: "openViewConfirmed",
    hasBinaryPayload: false,
    binding: BINDING,
    subscriberId: SUBSCRIBER_ID,
    cut: cut(),
    confirmationId: "confirmation-reader-actions",
    readId: null,
  };
}

function VersionPicker() {
  const [selected, select] = useState<FileArtifactVersion | null>(null);
  const history = useQuery(
    queryOptions<EpicListFileArtifactVersionsResponse, HostRpcError>({
      queryKey: ["reader-actions-file-history"],
      queryFn: () =>
        Promise.resolve({
          versions: [VERSION_TWO, VERSION_ONE],
          nextCursor: null,
          currentVersionNumber: 2,
        }),
      initialData: {
        versions: [VERSION_TWO, VERSION_ONE],
        nextCursor: null,
        currentVersionNumber: 2,
      },
    }),
  );
  return (
    <FileArtifactVersionPicker
      version={{
        object: LIVE_OBJECT,
        selectedVersion: selected,
        selectedVersionNumber: selected?.versionNumber ?? null,
        currentVersionNumber: 2,
        selectionAvailable: true,
        selectVersion: (version) => {
          mocks.pickedVersions.push(version);
          select(version);
        },
        availability: "available",
        history,
        showOlder: vi.fn(),
        showNewest: vi.fn(),
        hasNewer: false,
      }}
    />
  );
}

function InertToLiveFileSurface(props: SelectedPaneProps) {
  const { pendingRead, stage, phase, onPaint } = props;
  useLayoutEffect(() => {
    if (pendingRead) stage(pendingRead.read, { fileBody: "hello" });
  }, [pendingRead, stage]);
  useLayoutEffect(() => {
    if (phase === "confirmed") onPaint();
  }, [phase, onPaint]);
  if (phase !== "live") {
    return (
      <div data-open-inert="" className="flex h-full min-h-0 flex-col">
        <FileTextPreview text="hello" truncated={false} />
      </div>
    );
  }
  return (
    <FileArtifactViewer
      epicId={EPIC_ID}
      hostId={HOST_ID}
      name="readme.txt"
      object={LIVE_OBJECT}
      readSpan={readSpan}
      openingSeed={{
        sha256: LIVE_OBJECT.sha256,
        byteLength: LIVE_OBJECT.byteLength,
        mediaType: LIVE_OBJECT.mediaType,
        text: "hello",
        scrollTop: 0,
      }}
      toolbarControls={<VersionPicker />}
    />
  );
}

function installViewportGeometry(hitSelector: string): () => void {
  const rect = new DOMRect(0, 0, 400, 300);
  const rangeRect = new DOMRect(12, 12, 160, 20);
  const prevElementRect = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getBoundingClientRect",
  );
  const prevClientRects = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "getClientRects",
  );
  const prevVisibility = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "checkVisibility",
  );
  const prevRangeRect = Object.getOwnPropertyDescriptor(
    Range.prototype,
    "getBoundingClientRect",
  );
  const prevFromPoint = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => ({ length: 1, item: () => rect }),
  });
  Object.defineProperty(HTMLElement.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rangeRect,
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => document.querySelector(hitSelector),
  });
  return () => {
    const restore = (
      target: object,
      key: string,
      descriptor: PropertyDescriptor | undefined,
    ) => {
      if (descriptor === undefined) Reflect.deleteProperty(target, key);
      else Object.defineProperty(target, key, descriptor);
    };
    restore(HTMLElement.prototype, "getBoundingClientRect", prevElementRect);
    restore(HTMLElement.prototype, "getClientRects", prevClientRects);
    restore(HTMLElement.prototype, "checkVisibility", prevVisibility);
    restore(Range.prototype, "getBoundingClientRect", prevRangeRect);
    restore(document, "elementFromPoint", prevFromPoint);
  };
}

function ReaderFileSurface(
  props: SelectedPaneProps & { readonly retry?: () => void },
) {
  const { phase, onPaint } = props;
  useLayoutEffect(() => {
    if (phase !== "confirmed") return;
    const root = document.querySelector("[data-open-confirmed]");
    if (root) {
      Object.defineProperty(root, "getClientRects", {
        configurable: true,
        value: () => ({ length: 1, item: () => new DOMRect() }),
      });
    }
    onPaint();
  }, [phase, onPaint]);

  if (phase !== "live")
    return <div data-testid="confirmed-placeholder" data-pane-read="" />;

  mocks.writeGestures.push(props.dispatch.begin());
  return (
    <FileArtifactViewer
      epicId={EPIC_ID}
      hostId={HOST_ID}
      name="readme.txt"
      object={LIVE_OBJECT}
      readSpan={readSpan}
      openingSeed={{
        sha256: LIVE_OBJECT.sha256,
        byteLength: LIVE_OBJECT.byteLength,
        mediaType: LIVE_OBJECT.mediaType,
        text: "hello",
        scrollTop: 11,
      }}
      toolbarControls={<VersionPicker />}
    />
  );
}

function ExternalDropSurface(props: SelectedPaneProps) {
  const { phase, onPaint } = props;
  useLayoutEffect(() => {
    if (phase !== "confirmed") return;
    const root = document.querySelector("[data-open-confirmed]");
    if (root) {
      Object.defineProperty(root, "getClientRects", {
        configurable: true,
        value: () => ({ length: 1, item: () => new DOMRect() }),
      });
    }
    onPaint();
  }, [phase, onPaint]);
  return (
    <div
      data-testid="external-drop-target"
      data-phase={phase}
      onPointerDown={() => {
        mocks.externalPointerDowns++;
      }}
      onDragEnter={() => undefined}
      onDragLeave={() => undefined}
      onDrop={(event) => {
        mocks.externalDropFileCounts.push(event.dataTransfer.files.length);
      }}
    />
  );
}

function PaintWhenFileSurface(props: SelectedPaneProps) {
  const { onPaintWhen, phase } = props;
  const transcript = useRef<HTMLDivElement | null>(null);
  const [rowVersion, setRowVersion] = useState(0);
  const target = useCallback(() => {
    const root = transcript.current;
    return root === null ? null : visibleOpeningChatRow(root, "paint-row", 80);
  }, []);

  useLayoutEffect(() => {
    paintWhenFixture.replaceRow = () => setRowVersion((value) => value + 1);
    return () => {
      paintWhenFixture.replaceRow = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (phase !== "confirmed") return;
    const presentation = transcript.current?.closest<HTMLElement>(
      "[data-open-confirmed]",
    );
    if (presentation) {
      Object.defineProperty(presentation, "getClientRects", {
        configurable: true,
        value: () => ({ length: 1, item: () => new DOMRect() }),
      });
    }
    const list = transcript.current;
    const row = list?.querySelector<HTMLElement>("[data-row-key='paint-row']");
    if (!list || !row) return;
    Object.defineProperty(list, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(0, 100, 500, 500),
    });
    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(20, 120, 400, 80),
    });
    Object.defineProperty(row, "checkVisibility", {
      configurable: true,
      value: () => true,
    });
  }, [phase, rowVersion]);

  useLayoutEffect(() => {
    if (phase !== "confirmed" || !onPaintWhen) return;
    paintWhenFixture.cancel = onPaintWhen(target);
    return () => {
      paintWhenFixture.cancel?.();
      paintWhenFixture.cancel = null;
    };
  }, [onPaintWhen, phase, target]);

  return (
    <div data-testid="paint-surface">
      <div ref={transcript} data-open-row="paint-row">
        <div key={rowVersion} data-row-key="paint-row">
          <span>Confirmed message row</span>
        </div>
      </div>
      <div data-testid="paint-composer">Composer overlay</div>
    </div>
  );
}

const readSpan: ArtifactReadSpan = () =>
  Promise.resolve({
    bytes: new TextEncoder().encode("hello"),
    totalBytes: 5,
    mediaType: "text/plain",
  });

function FileSlot(props: {
  readonly client: FakeStreamClient;
  readonly prepare: (pane: PanePreparation) => void;
  readonly startedAt: number;
  readonly render?: (pane: SelectedPaneProps) => ReactNode;
}) {
  const paneInput: PaneInputs = {
    request: request(),
    client: props.client,
    node: fileNode(),
    epicId: EPIC_ID,
    tileId: "tile-reader-actions",
    viewTabId: "tab-reader-actions",
    isActive: true,
  };
  return (
    <QueryClientProvider client={new QueryClient()}>
      <OpeningSlot
        startedAt={props.startedAt}
        journey={1}
        input={paneInput}
        hostId={HOST_ID}
        prepare={props.prepare}
        render={props.render ?? ReaderFileSurface}
        retry={vi.fn()}
      />
    </QueryClientProvider>
  );
}

async function preparedPaintWhenSlot() {
  const client = new FakeStreamClient(true);
  const preparations: PanePreparation[] = [];
  const view = render(
    <FileSlot
      client={client}
      prepare={(pane) => preparations.push(pane)}
      startedAt={performance.now()}
      render={PaintWhenFileSurface}
    />,
  );
  const session = client.sessions[0];
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  const emit = (frame: OpenViewServerFrame) => session.emit(frame, null);
  emit({
    kind: "reserved",
    hasBinaryPayload: false,
    binding: BINDING,
    subscriberId: SUBSCRIBER_ID,
    readId: null,
    preview: null,
  });
  emit({
    kind: "granted",
    hasBinaryPayload: false,
    binding: BINDING,
    sequence: 0,
    remainingMs: 10_000,
    canDraft: false,
    home: { kind: "local", hostId: HOST_ID, generation: 1 },
    environmentId: null,
  });
  const preparation = preparations[0];
  preparation.apply(SUBSCRIBER_ID, cut(), { fileBody: "reader body" });
  preparation.opening.confirm(confirmation());
  await screen.findByTestId("paint-surface");
  await waitFor(() => expect(paintWhenFixture.cancel).toBeTypeOf("function"));
  return { client, session, view };
}

describe("OpeningSlot reader actions", () => {
  afterEach(() => {
    cleanup();
    mocks.download.mockReset();
    mocks.writeGestures.length = 0;
    mocks.pickedVersions.length = 0;
    mocks.externalDropFileCounts.length = 0;
    mocks.externalPointerDowns = 0;
    mocks.readBlob.mockClear();
    mocks.readPrefix.mockClear();
    paintWhenFixture.occluded = true;
    paintWhenFixture.replaceRow = null;
    paintWhenFixture.cancel = null;
    vi.unstubAllGlobals();
    if (previousElementFromPoint === undefined)
      Reflect.deleteProperty(document, "elementFromPoint");
    else
      Object.defineProperty(
        document,
        "elementFromPoint",
        previousElementFromPoint,
      );
    previousElementFromPoint = undefined;
  });

  it("allows a read-only file viewer to download and pick a version through the pane guard", async () => {
    const client = new FakeStreamClient(true);
    const preparations: PanePreparation[] = [];
    const prepare = (pane: PanePreparation) => {
      preparations.push(pane);
    };
    const user = userEvent.setup();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(performance.now()));
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    render(
      <FileSlot
        client={client}
        prepare={prepare}
        startedAt={performance.now()}
      />,
    );

    const session = client.sessions[0];
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    const emit = (frame: OpenViewServerFrame) => session.emit(frame, null);
    emit({
      kind: "reserved",
      hasBinaryPayload: false,
      binding: BINDING,
      subscriberId: SUBSCRIBER_ID,
      readId: null,
      preview: null,
    });
    emit({
      kind: "granted",
      hasBinaryPayload: false,
      binding: BINDING,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: { kind: "local", hostId: HOST_ID, generation: 1 },
      environmentId: null,
    });
    const preparation = preparations[0];
    preparation.apply(SUBSCRIBER_ID, cut(), { fileBody: "reader body" });
    preparation.opening.confirm(confirmation());
    expect(await screen.findByTestId("confirmed-placeholder")).toBeTruthy();
    await waitFor(() =>
      expect(session.framesOfKind("painted")).toHaveLength(1),
    );
    act(() => {
      emit({
        kind: "ready",
        hasBinaryPayload: false,
        binding: BINDING,
        confirmationId: "confirmation-reader-actions",
        canWrite: false,
      });
    });

    expect(
      await screen.findByRole("button", { name: "Download" }),
    ).toBeTruthy();
    expect(mocks.writeGestures.at(-1)).toBeNull();
    expect(await screen.findByText("hello")).toBeTruthy();
    expect(mocks.readBlob).not.toHaveBeenCalled();
    expect(mocks.readPrefix).not.toHaveBeenCalled();

    const versionButton = screen.getByRole("button", {
      name: "File version history: Latest",
    });
    fireEvent.pointerDown(versionButton, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(versionButton);
    await user.click(
      await screen.findByRole("menuitemradio", { name: /Version 1/ }),
    );
    expect(mocks.pickedVersions).toEqual([VERSION_ONE]);
    expect(
      await screen.findByRole("button", {
        name: "File version history: v1 of 2",
      }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce());
    expect(mocks.readBlob).not.toHaveBeenCalled();
    expect(mocks.readPrefix).not.toHaveBeenCalled();
  });

  it("binds an external file drop to one live drag entry and refuses entries from prior attempts", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(performance.now()));
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const externalFile = new File(["external content"], "external.txt", {
      type: "text/plain",
    });
    const dataTransfer = { files: [externalFile], types: ["Files"] };
    const firstClient = new FakeStreamClient(true);
    const firstPreparations: PanePreparation[] = [];
    const firstView = render(
      <FileSlot
        client={firstClient}
        prepare={(pane) => firstPreparations.push(pane)}
        startedAt={performance.now()}
        render={ExternalDropSurface}
      />,
    );
    const firstSession = firstClient.sessions[0];
    firstSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    firstSession.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding: BINDING,
        subscriberId: SUBSCRIBER_ID,
        readId: null,
        preview: null,
      },
      null,
    );
    firstSession.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding: BINDING,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "local", hostId: HOST_ID, generation: 1 },
        environmentId: null,
      },
      null,
    );
    const firstPreparation = firstPreparations[0];
    firstPreparation.apply(SUBSCRIBER_ID, cut(), { fileBody: "preview" });
    firstPreparation.opening.confirm(confirmation());
    const firstTarget = await screen.findByTestId("external-drop-target");
    await waitFor(() =>
      expect(firstSession.framesOfKind("painted")).toHaveLength(1),
    );

    // An OS file drag starts in the confirmed preview without a local
    // pointerdown. Its drop remains refused after that preview promotes.
    fireEvent(
      firstTarget,
      createEvent.dragEnter(firstTarget, { dataTransfer }),
    );
    act(() => {
      firstSession.emit(
        {
          kind: "ready",
          hasBinaryPayload: false,
          binding: BINDING,
          confirmationId: "confirmation-reader-actions",
          canWrite: false,
        },
        null,
      );
    });
    const promotedTarget = await screen.findByTestId("external-drop-target");
    await waitFor(() => expect(promotedTarget.dataset.phase).toBe("live"));
    const promotedDrop = createEvent.drop(promotedTarget, { dataTransfer });
    fireEvent(promotedTarget, promotedDrop);
    expect(promotedDrop.defaultPrevented).toBe(true);
    expect(mocks.externalDropFileCounts).toEqual([]);
    expect(mocks.externalPointerDowns).toBe(0);

    firstView.unmount();
    const secondClient = new FakeStreamClient(true);
    const secondPreparations: PanePreparation[] = [];
    render(
      <FileSlot
        client={secondClient}
        prepare={(pane) => secondPreparations.push(pane)}
        startedAt={performance.now()}
        render={ExternalDropSurface}
      />,
    );
    const secondSession = secondClient.sessions[0];
    secondSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    secondSession.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding: BINDING,
        subscriberId: SUBSCRIBER_ID,
        readId: null,
        preview: null,
      },
      null,
    );
    secondSession.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding: BINDING,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "local", hostId: HOST_ID, generation: 1 },
        environmentId: null,
      },
      null,
    );
    const secondPreparation = secondPreparations[0];
    secondPreparation.apply(SUBSCRIBER_ID, cut(), { fileBody: "preview" });
    secondPreparation.opening.confirm(confirmation());
    const secondTarget = await screen.findByTestId("external-drop-target");
    await waitFor(() =>
      expect(secondSession.framesOfKind("painted")).toHaveLength(1),
    );
    act(() => {
      secondSession.emit(
        {
          kind: "ready",
          hasBinaryPayload: false,
          binding: BINDING,
          confirmationId: "confirmation-reader-actions",
          canWrite: true,
        },
        null,
      );
    });
    await waitFor(() => expect(secondTarget.dataset.phase).toBe("live"));

    const latePriorAttemptDrop = createEvent.drop(secondTarget, {
      dataTransfer,
    });
    fireEvent(secondTarget, latePriorAttemptDrop);
    expect(latePriorAttemptDrop.defaultPrevented).toBe(true);
    expect(mocks.externalDropFileCounts).toEqual([]);

    fireEvent(
      secondTarget,
      createEvent.dragEnter(secondTarget, { dataTransfer }),
    );
    const acceptedDrop = createEvent.drop(secondTarget, { dataTransfer });
    fireEvent(secondTarget, acceptedDrop);
    expect(mocks.externalDropFileCounts).toEqual([1]);

    const duplicateDrop = createEvent.drop(secondTarget, { dataTransfer });
    fireEvent(secondTarget, duplicateDrop);
    expect(duplicateDrop.defaultPrevented).toBe(true);
    expect(mocks.externalDropFileCounts).toEqual([1]);

    fireEvent(
      secondTarget,
      createEvent.dragEnter(secondTarget, { dataTransfer }),
    );
    fireEvent(
      secondTarget,
      createEvent.dragLeave(secondTarget, { dataTransfer }),
    );
    const leftDragDrop = createEvent.drop(secondTarget, { dataTransfer });
    fireEvent(secondTarget, leftDragDrop);
    expect(leftDragDrop.defaultPrevented).toBe(true);
    expect(mocks.externalDropFileCounts).toEqual([1]);

    fireEvent(
      secondTarget,
      createEvent.dragEnter(secondTarget, { dataTransfer }),
    );
    const reenteredDrop = createEvent.drop(secondTarget, { dataTransfer });
    fireEvent(secondTarget, reenteredDrop);
    expect(mocks.externalDropFileCounts).toEqual([1, 1]);
    expect(mocks.externalPointerDowns).toBe(0);
  });

  it("allows navigation and layout-aware Copy while the confirmed pane awaits paint", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const { session } = await preparedPaintWhenSlot();
    const row = screen.getByText("Confirmed message row");
    // On Dvorak, KeyI types C and KeyC types J.
    for (const [input, allowed] of [
      [{ key: "Tab", code: "Tab" }, true],
      [{ key: "PageDown", code: "Numpad3" }, true],
      [{ key: "c", code: "KeyI", ctrlKey: true }, true],
      [{ key: "C", code: "KeyI", metaKey: true }, true],
      [{ key: "j", code: "KeyC", ctrlKey: true }, false],
      [{ key: "c", code: "KeyI" }, false],
      [{ key: "Enter", code: "Enter" }, false],
    ] as const) {
      expect(fireEvent.keyDown(row, input), input.key).toBe(allowed);
      expect(fireEvent.keyUp(row, input), input.key).toBe(allowed);
    }
    expect(session.framesOfKind("painted")).toHaveLength(0);
  });

  it("rechecks an occluded row and waits for the same replacement row across frames", async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      callbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      callbacks.delete(id);
    });
    previousElementFromPoint = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () =>
        paintWhenFixture.occluded
          ? document.querySelector("[data-testid='paint-composer']")
          : document.querySelector("[data-row-key='paint-row']"),
    });
    const deliverFrame = () => {
      const pending = callbacks.entries().next().value;
      if (!pending) throw new Error("expected a scheduled paint frame");
      callbacks.delete(pending[0]);
      act(() => pending[1](performance.now()));
    };

    const { session, view } = await preparedPaintWhenSlot();
    try {
      deliverFrame();
      expect(session.framesOfKind("painted")).toHaveLength(0);

      paintWhenFixture.occluded = false;
      deliverFrame();
      expect(session.framesOfKind("painted")).toHaveLength(0);

      act(() => paintWhenFixture.replaceRow?.());
      deliverFrame();
      expect(session.framesOfKind("painted")).toHaveLength(0);

      deliverFrame();
      await waitFor(() =>
        expect(session.framesOfKind("painted")).toHaveLength(1),
      );
    } finally {
      view.unmount();
    }
  });

  it("cancels a guarded paint callback when the pane is unmounted", async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextFrameId = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      callbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      callbacks.delete(id);
    });
    paintWhenFixture.occluded = false;
    previousElementFromPoint = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => document.querySelector("[data-row-key='paint-row']"),
    });

    const { session, view } = await preparedPaintWhenSlot();
    const pending = callbacks.entries().next().value;
    if (!pending) throw new Error("expected a scheduled paint frame");
    callbacks.delete(pending[0]);
    act(() => pending[1](performance.now()));
    const stale = callbacks.values().next().value;
    expect(stale).toBeTypeOf("function");
    view.unmount();
    if (typeof stale === "function") stale(performance.now());
    expect(session.framesOfKind("painted")).toHaveLength(0);
    expect(callbacks.size).toBe(0);
  });

  it("keeps observing after inert file useful-paint and signals live-paint on the ordinary viewer", async () => {
    vi.useFakeTimers();
    localStorage.setItem("traycer:perf:telemetry", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const restoreGeometry = installViewportGeometry(
      "[data-artifact-file-text]",
    );
    const client = new FakeStreamClient(true);
    const preparations: PanePreparation[] = [];
    const paneInput: PaneInputs = {
      request: {
        ...request(),
        resource: {
          kind: "artifact",
          artifactId: ARTIFACT_ID,
          read: true,
          target: null,
        },
      },
      client,
      node: fileNode(),
      epicId: EPIC_ID,
      tileId: "tile-reader-actions",
      viewTabId: "tab-reader-actions",
      isActive: true,
    };
    const prefix = "[traycer-perf] ";
    const recordedStages = () =>
      warn.mock.calls.flatMap(([line]) => {
        if (typeof line !== "string" || !line.startsWith(prefix)) return [];
        const parsed = JSON.parse(line.slice(prefix.length)) as {
          readonly name: string;
          readonly fields: {
            readonly stage: string;
            readonly elapsedMs: number;
          };
        };
        return parsed.name === "task.open" ? [parsed.fields] : [];
      });
    let disposePane: (() => void) | undefined;
    try {
      selectRoute(
        {
          epicId: EPIC_ID,
          tabId: "tab-reader-actions",
          resource: ARTIFACT_ID,
          instance: INSTANCE_ID,
        },
        "link",
      );
      const view = render(
        <div
          data-testid="bound-file-pane"
          data-open-bound=""
          data-active="true"
        >
          <QueryClientProvider client={new QueryClient()}>
            <OpeningSlot
              startedAt={performance.now()}
              journey={1}
              input={paneInput}
              hostId={HOST_ID}
              prepare={(pane) => preparations.push(pane)}
              render={InertToLiveFileSurface}
              retry={vi.fn()}
            />
          </QueryClientProvider>
        </div>,
      );
      disposePane = commitOpeningPane({
        element: screen.getByTestId("bound-file-pane"),
        epicId: EPIC_ID,
        tabId: "tab-reader-actions",
        hostId: HOST_ID,
        node: fileNode(),
      });
      const session = client.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const read = { readId: "file-read-1", manifestId: null, cut: cut() };
      act(() => {
        session.emit(
          {
            kind: "reserved",
            hasBinaryPayload: false,
            binding: BINDING,
            subscriberId: SUBSCRIBER_ID,
            readId: read.readId,
            preview: null,
          },
          null,
        );
        session.emit(
          {
            kind: "granted",
            hasBinaryPayload: false,
            binding: BINDING,
            sequence: 0,
            remainingMs: 10_000,
            canDraft: false,
            home: { kind: "local", hostId: HOST_ID, generation: 1 },
            environmentId: null,
          },
          null,
        );
        session.emit(
          {
            kind: "read",
            hasBinaryPayload: false,
            binding: BINDING,
            read,
            material: {
              kind: "artifact",
              text: "hello",
              mediaType: "text/plain",
              byteLength: 5,
              sha256: LIVE_OBJECT.sha256,
            },
          },
          null,
        );
      });
      act(() => {
        session.emit(
          {
            kind: "confirmed",
            hasBinaryPayload: false,
            binding: BINDING,
            confirmation: { ...confirmation(), readId: read.readId },
          },
          null,
        );
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      expect(session.framesOfKind("painted")).toHaveLength(1);
      const afterInert = recordedStages();
      const useful = afterInert.find((entry) => entry.stage === "useful-paint");
      expect(useful).toBeDefined();
      expect(afterInert.map((entry) => entry.stage)).not.toContain(
        "live-paint",
      );

      act(() => {
        vi.advanceTimersByTime(120);
        session.emit(
          {
            kind: "ready",
            hasBinaryPayload: false,
            binding: BINDING,
            confirmationId: "confirmation-reader-actions",
            canWrite: false,
          },
          null,
        );
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      const afterLive = recordedStages();
      const live = afterLive.find((entry) => entry.stage === "live-paint");
      expect(live).toBeDefined();
      expect(live?.elapsedMs).toBeGreaterThan(useful?.elapsedMs ?? 0);
      view.unmount();
    } finally {
      disposePane?.();
      abandonTaskOpen();
      restoreGeometry();
      warn.mockRestore();
      localStorage.removeItem("traycer:perf:telemetry");
      vi.useRealTimers();
    }
  });

  it("logs attempt, paint, and surface diagnostics once when a confirmed pane stays unready past 2000 ms", async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    try {
      const client = new FakeStreamClient(true);
      const preparations: PanePreparation[] = [];
      const paneInput: PaneInputs = {
        request: request(),
        client,
        node: fileNode(),
        epicId: EPIC_ID,
        tileId: "tile-delayed-diag",
        viewTabId: "tab-delayed-diag",
        isActive: true,
      };
      function StalledPaintSurface(props: SelectedPaneProps): ReactNode {
        const { onPaintWhen, registerPaintDiagnostic, phase } = props;
        useLayoutEffect(() => {
          if (phase !== "confirmed" || !onPaintWhen) return;
          return onPaintWhen(() => null);
        }, [onPaintWhen, phase]);
        useLayoutEffect(() => {
          if (phase !== "confirmed" || !registerPaintDiagnostic) return;
          return registerPaintDiagnostic(() => ({
            reason: "occluded",
            occludedBy: "div[data-chat-composer]",
          }));
        }, [phase, registerPaintDiagnostic]);
        return <div data-testid="stalled-surface">Confirmed content</div>;
      }

      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <OpeningSlot
            startedAt={performance.now()}
            journey={1}
            input={paneInput}
            hostId={HOST_ID}
            prepare={(pane) => preparations.push(pane)}
            render={StalledPaintSurface}
            retry={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const session = client.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const confirmedCut = { ...cut(), anchorOrdinal: 1960 };
      act(() => {
        session.emit(
          {
            kind: "reserved",
            hasBinaryPayload: false,
            binding: BINDING,
            subscriberId: SUBSCRIBER_ID,
            readId: null,
            preview: null,
          },
          null,
        );
        session.emit(
          {
            kind: "granted",
            hasBinaryPayload: false,
            binding: BINDING,
            sequence: 0,
            remainingMs: 10_000,
            canDraft: false,
            home: { kind: "local", hostId: HOST_ID, generation: 1 },
            environmentId: null,
          },
          null,
        );
      });
      act(() => {
        preparations[0].apply(SUBSCRIBER_ID, confirmedCut, { kind: "live" });
        preparations[0].opening.confirm({
          ...confirmation(),
          cut: confirmedCut,
        });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_999);
      });
      expect(
        warnSpy.mock.calls.filter(([msg]) => msg === "[opening] delayed"),
      ).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      const delayedCalls = warnSpy.mock.calls.filter(
        ([msg]) => msg === "[opening] delayed",
      );
      expect(delayedCalls).toHaveLength(1);
      expect(delayedCalls[0][1]).toMatchObject({
        epicId: EPIC_ID,
        hostId: HOST_ID,
        paneId: INSTANCE_ID,
        status: "granted",
        phase: "confirmed",
        hasContent: true,
        attempt: {
          reserved: true,
          granted: true,
          hasApplied: true,
          hasConfirmed: true,
          painted: false,
          ready: false,
          cutAnchorOrdinal: 1960,
        },
        paint: {
          scheduled: true,
          lastRootReject: "target-null",
        },
        surface: {
          reason: "occluded",
          occludedBy: "div[data-chat-composer]",
        },
      });
      view.unmount();
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

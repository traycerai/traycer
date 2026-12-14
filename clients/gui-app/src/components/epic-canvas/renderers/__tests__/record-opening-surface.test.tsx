import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type {
  OpenViewConfirmation,
  OpenViewRead,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import {
  canvasOpeningCut,
  type CanvasSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { OpenViewClient } from "@traycer-clients/shared/host-transport/open-view-client";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { CommGraphCloudSubscriptionManager } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphCloudSubscriptionHandlers } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { RecordOpeningSurface } from "../record-opening-surface";
import * as recordOpeningPrepare from "../record-opening-prepare";
import { InstalledRecord, stageRecordRead } from "../record-opening-read";
import {
  positionKey,
  recordOpeningResource,
  rememberPosition,
} from "../record-opening-resource";
import * as taskOpen from "@/lib/perf/task-open";
import { OpeningSlot } from "../../opening/opening-slot";
import { openPaneAttempt, type PaneSnapshot } from "../../opening/pane-attempt";
import type {
  PanePreparation,
  SelectedPaneProps,
} from "../../opening/selected-pane";

import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";

const EPIC_ID = "task-record-opening";
const HOST_ID = "host-record-opening";
const USER_ID = "user-record-opening";
const TASK_HOME = { kind: "local", hostId: HOST_ID, generation: 1 } as const;
const GRAPH_HOST_IDS: ReadonlyArray<string> = [];

const state = vi.hoisted(() => ({
  handle: null as OpenEpicStoreHandle | null,
  deletedLoading: false,
  graphMode: "graph" as "graph" | "office" | "empty",
  recordsHub: false,
  recordsHubHosts: [] as string[],
  yjsLayoutReads: 0,
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/lib/history-navigation/use-history-nav-state", () => ({
  useHistoryNavState: () => ({ canGoBack: false }),
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => state.handle,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (value: unknown) => unknown) =>
    selector({ isDirty: false, unsyncedQueueSize: 0 }),
}));
vi.mock("@/hooks/host/use-host-records-hub", () => ({
  useHostRecordsHubQuery: (hostId: string | null) => {
    state.recordsHubHosts.push(hostId ?? "");
    return { data: { recordsHub: state.recordsHub }, isError: false };
  },
}));
vi.mock("@/lib/epic-selectors", () => ({
  useHeldEpicArtifactBody: () => null,
}));
vi.mock("@/components/epic-canvas/canvas/pane-opener", () => ({
  PaneOpener: () => <div data-testid="pane-opener" />,
}));
vi.mock("../deleted-artifacts-tile", () => ({
  DeletedArtifactsTile: () => (
    <div data-testid="ordinary-deleted-tile">
      {state.deletedLoading ? (
        <p>Loading deleted artifacts…</p>
      ) : (
        <p data-deleted-entry="">report.md</p>
      )}
    </div>
  ),
}));
vi.mock("../object-artifact-tile", () => ({
  ObjectArtifactTile: ({
    openingLayout,
  }: {
    openingLayout?: { getSnapshot: () => { layout: { title: string } } };
  }) => (
    <div
      data-testid="ordinary-object-tile"
      data-layout-title={openingLayout?.getSnapshot().layout.title}
    />
  ),
}));
vi.mock("../spec-tile", () => ({
  SpecTile: () => <div data-testid="ordinary-spec-content" />,
}));
vi.mock("../review-tile", () => ({ ReviewTile: () => null }));
vi.mock("../story-tile", () => ({ StoryTile: () => null }));
vi.mock("../ticket-tile", () => ({ TicketTile: () => null }));
vi.mock(
  "@/components/canvas-artifact/use-canvas-layout",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/canvas-artifact/use-canvas-layout")
    >()),
    useCanvasLayoutDocument: () => {
      state.yjsLayoutReads += 1;
      return null;
    },
  }),
);
vi.mock(
  "@traycer-clients/shared/replica-runtime/worker/artifact-opening",
  () => ({
    activateOpeningArtifact: vi.fn(),
  }),
);
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphEvents: () => ({ events: [] }),
}));
vi.mock("../../comm-graph/use-comm-graph-agents", () => ({
  useCommGraphAgents: () => ({ nodes: [], hostIds: GRAPH_HOST_IDS }),
}));
vi.mock("../comm-graph-tile", () => ({
  CommGraphContent: () => (
    <div data-testid="ordinary-graph-content">
      {state.graphMode === "empty" && (
        <p data-testid="comm-graph-empty">No agents in this task yet.</p>
      )}
      {state.graphMode === "office" && <canvas data-office-drawn="" />}
      {state.graphMode === "graph" && (
        <button
          type="button"
          data-testid="comm-graph-node-agent-a"
          data-host-status="online"
        >
          Agent A
        </button>
      )}
    </div>
  ),
}));

function createRequest(resource: OpenViewRequest["resource"]): OpenViewRequest {
  return {
    epicId: EPIC_ID,
    environmentId: null,
    hostId: HOST_ID,
    home: TASK_HOME,
    windowId: "window-record-opening",
    paneId: "pane-record-opening",
    generation: 1,
    resource,
    preview: 1,
  };
}

function createTaskHandle(): OpenEpicStoreHandle {
  const pair = createFakeBridgePair("sync");
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const runtime: EpicRuntimeBinding = {
    port: main,
    command: () => undefined,
    awarenessOut: () => undefined,
    currentUser: () => undefined,
    detach: () => undefined,
    dispose: () => undefined,
  };
  const handle = createOpenEpicStore({
    epicId: EPIC_ID,
    userId: USER_ID,
    hostId: HOST_ID,
    onWakeTransport: () => undefined,
    runtime,
    accounting: createProcessBackedAccountingPort({
      hostId: HOST_ID,
      epicId: EPIC_ID,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  handle.projection.apply({ installedArm: "lanes" }, 1);
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  return handle;
}

function createPane<R extends EpicCanvasTileRef>(
  node: R,
  request: OpenViewRequest,
  client: FakeStreamClient,
): SelectedPaneProps<R> {
  const opening = new OpenViewClient({
    client,
    request,
    onEvent: vi.fn(),
    onClose: vi.fn(),
  });
  vi.spyOn(opening, "permits").mockReturnValue(true);
  const abort = new AbortController();
  const binding = {
    attemptId: "attempt-record-opening",
    viewId: "view-record-opening",
  };
  const grant: SelectedPaneProps<R>["grant"] = {
    kind: "granted",
    hasBinaryPayload: false,
    binding,
    sequence: 0,
    remainingMs: 10_000,
    canDraft: false,
    home: TASK_HOME,
    environmentId: request.environmentId,
  };
  const pane: SelectedPaneProps<R> = {
    attemptId: binding.attemptId,
    viewId: binding.viewId,
    request,
    client,
    opening,
    signal: abort.signal,
    binding,
    epicId: EPIC_ID,
    tileId: "pane-record-opening",
    viewTabId: "tab-record-opening",
    node,
    isActive: true,
    subscriberId: "subscriber-record-opening",
    readId: null,
    phase: "confirmed",
    grant,
    dispatch: {
      begin: () => Symbol("gesture"),
      allows: (gesture) => gesture !== null,
    },
    preview: null,
    pendingRead: null,
    authoritative: null,
    cut: null,
    apply: vi.fn(),
    stage: vi.fn(),
    fail: vi.fn(),
    retry: vi.fn(),
    anchor: vi.fn(),
    page: vi.fn(),
    discard: vi.fn(),
    onPaint: vi.fn(),
  };
  return pane;
}

function cloudEvent(): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId: "event-record-opening",
    originHostId: "origin-host-record-opening",
    originSequence: 1,
    ingestVersion: 1,
    kind: "a2a_message",
    capturedAt: 1_000,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: "response-record-opening",
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
  };
}

beforeEach(() => {
  state.recordsHub = false;
  state.recordsHubHosts.length = 0;
  state.yjsLayoutReads = 0;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Record viewer", email: "" },
    contextMetadata: { userId: USER_ID, username: "record-viewer" },
  });
});

afterEach(() => {
  cleanup();
  state.handle?.dispose();
  state.handle = null;
  state.deletedLoading = false;
  state.graphMode = "graph";
  state.recordsHub = false;
  state.recordsHubHosts.length = 0;
  state.yjsLayoutReads = 0;
  __getOpenEpicRegistryForTests().disposeAll();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function installRecordPaintGeometry(hitSelector: string): () => void {
  const rect = new DOMRect(0, 0, 480, 320);
  const rangeRect = new DOMRect(16, 16, 180, 20);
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

function readPerfStages(calls: ReadonlyArray<ReadonlyArray<unknown>>) {
  const prefix = "[traycer-perf] ";
  return calls.flatMap(([line]) => {
    if (typeof line !== "string" || !line.startsWith(prefix)) return [];
    const parsed = JSON.parse(line.slice(prefix.length)) as {
      readonly name: string;
      readonly fields: { readonly stage: string; readonly elapsedMs: number };
    };
    return parsed.name === "task.open" ? [parsed.fields] : [];
  });
}

describe("RecordOpeningSurface", () => {
  it("holds Yjs canvas preview paint on records hosts until the records snapshot arrives", async () => {
    state.recordsHub = true;
    const node: EpicArtifactRef = {
      id: "records-canvas",
      instanceId: "records-canvas-pane",
      type: "canvas",
      name: "Canvas",
      hostId: HOST_ID,
    };
    const resource = recordOpeningResource(node);
    if (!resource) throw new Error("Expected a canvas opening destination");
    expect(resource).toMatchObject({ kind: "artifact", canvas: true });
    const request = createRequest(resource);
    const client = new FakeStreamClient(true);
    const openRecordBody = vi.spyOn(recordOpeningPrepare, "openRecordBody");
    const apply = vi.fn<SelectedPaneProps["apply"]>();
    const pane = { ...createPane(node, request, client), apply };
    const confirmApplied = vi.spyOn(pane.opening, "confirmApplied");
    const controlSession = client.sessions.find(
      (_session, index) => client.subscribes[index]?.method === "epic.openView",
    );
    if (!controlSession)
      throw new Error("expected the open-view control session");
    controlSession.negotiatedSchemaVersion = { major: 1, minor: 0 };
    controlSession.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding: pane.binding,
        subscriberId: pane.subscriberId,
        readId: null,
        preview: null,
      },
      null,
    );
    controlSession.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding: pane.binding,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: TASK_HOME,
        environmentId: null,
      },
      null,
    );
    const preview = {
      cut: {
        revision: "1".repeat(64),
        anchor: "1".repeat(64) + "/board:stale",
        empty: false,
        window: 0,
      },
      content: {
        kind: "artifact" as const,
        text: "Stale Yjs canvas",
        rows: [
          {
            id: "board:stale",
            text: "Stale Yjs canvas",
            x: 0,
            y: 0,
            w: 100,
            h: 80,
          },
        ],
        truncated: false,
      },
      before: null,
      after: null,
    };
    const view = render(
      <TabHostContext.Provider value={HOST_ID}>
        <RecordOpeningSurface {...pane} phase="preview" preview={preview} />
      </TabHostContext.Provider>,
    );

    expect(screen.queryByText("Stale Yjs canvas")).toBeNull();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(
      client.subscribes.filter(({ method }) => method === "canvas.subscribe"),
    ).toHaveLength(0);
    expect(state.recordsHubHosts).toContain(HOST_ID);

    const handle = createTaskHandle();
    state.handle = handle;
    const canvasProjection: ArtifactProjection = {
      id: node.id,
      kind: "canvas",
      title: node.name,
      folderName: node.id,
      parentId: null,
      artifactRoomId: null,
      createdAt: 0,
      updatedAt: 0,
      status: null,
      createdManually: true,
    };
    handle.store.setState((current) => ({
      ...current,
      artifacts: {
        allIds: [...current.artifacts.allIds, node.id],
        byId: { ...current.artifacts.byId, [node.id]: canvasProjection },
      },
    }));
    view.rerender(
      <TabHostContext.Provider value={HOST_ID}>
        <RecordOpeningSurface {...pane} phase="waiting" />
      </TabHostContext.Provider>,
    );
    const canvasOpen = client.subscribesAtVersion.find(
      ({ method }) => method === "canvas.subscribe",
    );
    expect(canvasOpen).toMatchObject({
      method: "canvas.subscribe",
      schemaVersion: { major: 1, minor: 1 },
      params: {
        epicId: EPIC_ID,
        artifactId: node.id,
        opening: pane.binding,
      },
    });
    expect(screen.queryByText("Stale Yjs canvas")).toBeNull();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(state.yjsLayoutReads).toBe(0);
    expect(openRecordBody).not.toHaveBeenCalled();
    expect(pane.apply).not.toHaveBeenCalled();
    expect(
      client.subscribes.filter(({ method }) => method === "artifact.subscribe"),
    ).toHaveLength(0);

    const snapshot: CanvasSubscribeServerFrameV10 = {
      kind: "snapshot",
      hasBinaryPayload: false,
      artifactId: node.id,
      snapshot: {
        v: 1,
        title: "Records canvas",
        pages: [{ id: "page-1", name: "Records page", pos: "a0" }],
        boards: {},
        order: [],
        notes: {},
        extra: {},
      },
      canUndo: false,
      canRedo: false,
      revision: 1,
      byteLength: 128,
      tooLarge: false,
      readOnly: false,
    };
    const canvasSession = client.sessions.find(
      (_session, index) =>
        client.subscribes[index]?.method === "canvas.subscribe",
    );
    if (!canvasSession)
      throw new Error("expected the records canvas subscription");
    await act(async () => {
      canvasSession.emit(snapshot, null);
      await Promise.resolve();
    });
    expect(pane.apply).not.toHaveBeenCalled();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(screen.queryByText("Records page")).toBeNull();

    const cut = canvasOpeningCut(snapshot);
    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding: pane.binding,
      subscriberId: pane.subscriberId,
      cut,
      confirmationId: "records-canvas-confirmation",
      readId: null,
    };
    await act(async () => {
      canvasSession.emit(confirmation, null);
      await Promise.resolve();
    });
    expect(pane.fail).not.toHaveBeenCalled();
    expect(confirmApplied).toHaveBeenCalledOnce();
    expect(pane.apply).toHaveBeenCalledOnce();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(openRecordBody).not.toHaveBeenCalled();
    expect(
      client.subscribes.filter(({ method }) => method === "artifact.subscribe"),
    ).toHaveLength(0);
    const applied = apply.mock.calls.at(0);
    if (!applied) throw new Error("Expected the confirmed records layout");
    const admitted = { cut: applied[1], payload: applied[2] };
    view.rerender(
      <TabHostContext.Provider value={HOST_ID}>
        <RecordOpeningSurface
          {...pane}
          phase="confirmed"
          authoritative={admitted.payload}
          cut={admitted.cut}
        />
      </TabHostContext.Provider>,
    );
    expect(screen.getByText("Records page")).toBeTruthy();
    expect(pane.onPaint).toHaveBeenCalledOnce();
    expect(state.yjsLayoutReads).toBe(0);

    view.rerender(
      <TabHostContext.Provider value={HOST_ID}>
        <RecordOpeningSurface
          {...pane}
          phase="live"
          authoritative={admitted.payload}
          cut={admitted.cut}
        />
      </TabHostContext.Provider>,
    );
    expect(
      screen
        .getByTestId("ordinary-object-tile")
        .getAttribute("data-layout-title"),
    ).toBe("Records canvas");
  });

  it("acknowledges an undecodable preview without losing the ordinary file viewer", () => {
    state.handle = createTaskHandle();
    const node = {
      type: "file",
      id: "invalid-image",
      instanceId: "invalid-image-view",
      name: "Unreadable.png",
      hostId: HOST_ID,
    } as const;
    const resource = recordOpeningResource(node);
    if (!resource) throw new Error("Expected an artifact destination");
    const pane = createPane(
      node,
      createRequest(resource),
      new FakeStreamClient(true),
    );
    const onUnavailable = vi.fn();
    const authoritative = new InstalledRecord({
      kind: "artifact",
      text: "AAAA",
      mediaType: "image/png",
      byteLength: 3,
      sha256: "1".repeat(64),
    });
    const view = render(
      <RecordOpeningSurface
        {...pane}
        authoritative={authoritative}
        onUnavailable={onUnavailable}
      />,
    );
    fireEvent.error(screen.getByRole("img", { name: node.name }));
    expect(onUnavailable).toHaveBeenCalledOnce();
    expect(pane.onPaint).not.toHaveBeenCalled();
    expect(pane.fail).not.toHaveBeenCalled();
    view.rerender(
      <RecordOpeningSurface
        {...pane}
        phase="live"
        authoritative={authoritative}
      />,
    );
    expect(screen.getByTestId("ordinary-object-tile")).toBeTruthy();
  });

  it("paints the exact saved document block with the ordinary handle held", () => {
    const node = {
      type: "spec",
      id: "saved-spec",
      instanceId: "saved-spec-view",
      name: "Saved spec",
      hostId: HOST_ID,
    } as const;
    const anchor = "1".repeat(64) + "/block:30";
    rememberPosition(positionKey(node.instanceId), { anchor, offset: 0 });
    const resource = recordOpeningResource(node);
    if (!resource) throw new Error("Expected the saved spec destination");
    const pane = createPane(
      node,
      createRequest(resource),
      new FakeStreamClient(true),
    );
    const text = "Saved block thirty";
    render(
      <RecordOpeningSurface
        {...pane}
        phase="preview"
        preview={{
          cut: { revision: "2".repeat(64), anchor, empty: false, window: 0 },
          content: {
            kind: "artifact",
            text,
            rows: [{ id: "block:30", text }],
            truncated: true,
          },
          before: null,
          after: null,
        }}
      />,
    );
    expect(screen.getByText(text)).toBeTruthy();
    expect(pane.onPaint).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("ordinary-spec-content")).toBeNull();
  });

  it("activates an ordinary rich file without measuring its loading copy as content", () => {
    const stage = vi.spyOn(taskOpen, "openingPaneStage");
    const client = new FakeStreamClient(true);
    const request = createRequest({
      kind: "artifact",
      artifactId: "report",
      read: true,
      target: null,
    });
    const snapshots: PaneSnapshot[] = [];
    const stop = openPaneAttempt(
      {
        client,
        request,
        epicId: EPIC_ID,
        viewTabId: "tab-record-opening",
        tileId: "pane-record-opening",
        isActive: true,
        node: {
          type: "file",
          id: "report",
          instanceId: "report-view",
          name: "Report.pdf",
          hostId: HOST_ID,
        },
      },
      () => undefined,
      (snapshot) => snapshots.push(snapshot),
    );
    try {
      const session = client.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const binding = { attemptId: "rich-attempt", viewId: "rich-view" };
      const subscriberId = "rich-subscriber";
      const read: OpenViewRead = {
        readId: "rich-read",
        manifestId: null,
        cut: {
          revision: "4".repeat(64),
          anchor: "report",
          empty: false,
          window: 0,
        },
      };
      const confirmation: OpenViewConfirmation = {
        kind: "openViewConfirmed",
        hasBinaryPayload: false,
        binding,
        subscriberId,
        cut: read.cut,
        confirmationId: "rich-confirmation",
        readId: read.readId,
      };
      session.emit(
        {
          kind: "reserved",
          hasBinaryPayload: false,
          binding,
          subscriberId,
          readId: read.readId,
          preview: null,
        },
        null,
      );
      session.emit(
        {
          kind: "granted",
          hasBinaryPayload: false,
          binding,
          sequence: 0,
          remainingMs: 10_000,
          canDraft: false,
          home: TASK_HOME,
          environmentId: null,
        },
        null,
      );
      const material = {
        kind: "artifact",
        text: null,
        mediaType: "application/pdf",
        byteLength: 18,
        sha256: "a".repeat(64),
      } as const;
      session.emit(
        { kind: "read", hasBinaryPayload: false, binding, read, material },
        null,
      );
      const pending = snapshots.at(-1)?.surface;
      if (!pending?.pendingRead)
        throw new Error("Expected the exact file read");
      pending.stage(pending.pendingRead.read, new InstalledRecord(material));
      session.emit(
        { kind: "confirmed", hasBinaryPayload: false, binding, confirmation },
        null,
      );
      const confirmed = snapshots.at(-1)?.surface;
      expect(confirmed?.phase).toBe("confirmed");
      confirmed?.onPaint();
      expect(session.framesOfKind("painted")).toHaveLength(1);
      expect(stage.mock.calls.map((call) => call[1])).not.toContain(
        "useful-paint",
      );
      expect(stage.mock.calls.map((call) => call[1])).not.toContain(
        "live-paint",
      );
      session.emit(
        {
          kind: "ready",
          hasBinaryPayload: false,
          binding,
          confirmationId: confirmation.confirmationId,
          canWrite: false,
        },
        null,
      );
      expect(snapshots.at(-1)?.surface?.phase).toBe("live");
    } finally {
      stop();
      stage.mockRestore();
    }
  });

  it("paints a confirmed cloud graph while task handle acquisition is held, then mounts live content for its matching handle", () => {
    const handlers: CommGraphCloudSubscriptionHandlers[] = [];
    const manager = new CommGraphCloudSubscriptionManager(
      EPIC_ID,
      (request) => {
        handlers.push(request.handlers);
        return { close: vi.fn() };
      },
      () => undefined,
      0,
    );
    manager.setRelayHostIds(["relay-record-opening"]);
    manager.attach();
    const captured = handlers[0];
    captured.onAvailability("available");
    captured.onSnapshot([cloudEvent()], 1, null);
    captured.onCaughtUp(
      { ingestVersion: 1, eventId: "event-record-opening" },
      1,
    );
    const pane = {
      ...createPane(
        makeCommGraphTileRef(EPIC_ID),
        createRequest({ kind: "graph" }),
        new FakeStreamClient(true),
      ),
      authoritative: manager,
    };

    const view = render(<RecordOpeningSurface {...pane} />);
    expect(screen.getByText("agent-a → agent-b · a2a_message")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-graph-content")).toBeNull();

    state.handle = createTaskHandle();
    view.rerender(<RecordOpeningSurface {...pane} phase="live" />);
    expect(screen.getByTestId("ordinary-graph-content")).toBeTruthy();
    manager.dispose();
  });

  it("paints a confirmed deleted summary without a task handle", () => {
    const pane = {
      ...createPane(
        makeDeletedArtifactsTileRef(EPIC_ID, HOST_ID),
        createRequest({ kind: "deleted" }),
        new FakeStreamClient(true),
      ),
      authoritative: new InstalledRecord({
        kind: "deleted",
        text: "Deleted file: report.md",
        truncated: false,
      }),
    };

    render(<RecordOpeningSurface {...pane} />);

    expect(screen.getByText("Deleted file: report.md")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-deleted-tile")).toBeNull();
  });

  it("requires an affirmative read of the selected blank and its matching task", async () => {
    const node = makeBlankTileRef();
    const request = {
      ...createRequest({ kind: "blank" }),
      paneId: node.instanceId,
    };
    const pane = createPane(node, request, new FakeStreamClient(true));
    const read: OpenViewRead = {
      readId: "blank-read",
      manifestId: null,
      cut: {
        revision: "0".repeat(64),
        anchor: "blank",
        empty: true,
        window: 0,
      },
    };
    const pending = {
      ...pane,
      readId: read.readId,
      pendingRead: { read, material: { kind: "blank" } as const },
    };
    expect(await stageRecordRead(pending, null)).toBeNull();
    const view = render(<RecordOpeningSurface {...pane} phase="waiting" />);
    expect(screen.queryByTestId("pane-opener")).toBeNull();

    state.handle = createTaskHandle();
    expect(
      await stageRecordRead(
        { ...pending, request: { ...request, paneId: "different-pane" } },
        state.handle,
      ),
    ).toBeNull();
    const confirmed = await stageRecordRead(pending, state.handle);
    expect(confirmed).toBeInstanceOf(InstalledRecord);
    view.rerender(<RecordOpeningSurface {...pane} phase="live" />);
    expect(screen.queryByTestId("pane-opener")).toBeNull();

    view.rerender(
      <RecordOpeningSurface {...pane} phase="live" authoritative={confirmed} />,
    );
    expect(screen.getByTestId("pane-opener")).toBeTruthy();
  });

  it("records useful-paint on the graph summary while held and delays live-paint until ordinary graph content is visible", async () => {
    vi.useFakeTimers();
    localStorage.setItem("traycer:perf:telemetry", "1");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const restoreGeometry = installRecordPaintGeometry(
      '[data-testid="comm-graph-node-agent-a"]',
    );
    const handlers: CommGraphCloudSubscriptionHandlers[] = [];
    const manager = new CommGraphCloudSubscriptionManager(
      EPIC_ID,
      (request) => {
        handlers.push(request.handlers);
        return { close: vi.fn() };
      },
      () => undefined,
      0,
    );
    manager.setRelayHostIds(["relay-record-opening"]);
    manager.attach();
    handlers[0].onAvailability("available");
    handlers[0].onSnapshot([cloudEvent()], 1, null);
    handlers[0].onCaughtUp(
      { ingestVersion: 1, eventId: "event-record-opening" },
      1,
    );
    const client = new FakeStreamClient(true);
    const node = makeCommGraphTileRef(EPIC_ID);
    const request = createRequest({ kind: "graph" });
    const preparations: PanePreparation[] = [];
    const prepare = (pane: PanePreparation) => {
      preparations.push(pane);
    };
    const retry = vi.fn();
    const input = {
      request,
      client,
      node,
      epicId: EPIC_ID,
      tileId: "pane-record-opening",
      viewTabId: "tab-record-opening",
      isActive: true,
    };
    let disposePane: (() => void) | undefined;
    try {
      taskOpen.selectRoute(
        {
          epicId: EPIC_ID,
          tabId: "tab-record-opening",
          resource: node.id,
          instance: node.instanceId,
        },
        "link",
      );
      const startedAt = performance.now();
      const renderSlot = () => (
        <div
          data-testid="bound-graph-pane"
          data-open-bound=""
          data-active="true"
        >
          <OpeningSlot
            startedAt={startedAt}
            journey={1}
            input={input}
            hostId={HOST_ID}
            prepare={prepare}
            render={RecordOpeningSurface}
            retry={retry}
          />
        </div>
      );
      const view = render(renderSlot());
      disposePane = taskOpen.commitOpeningPane({
        element: screen.getByTestId("bound-graph-pane"),
        epicId: EPIC_ID,
        tabId: "tab-record-opening",
        hostId: HOST_ID,
        node,
      });
      const session = client.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const binding = { attemptId: "graph-attempt", viewId: "graph-view" };
      const subscriberId = "graph-subscriber";
      const cut = {
        revision: "graph-rev-1",
        anchor: "event-record-opening",
        empty: false,
        window: 0,
      };
      act(() => {
        session.emit(
          {
            kind: "reserved",
            hasBinaryPayload: false,
            binding,
            subscriberId,
            readId: null,
            preview: null,
          },
          null,
        );
        session.emit(
          {
            kind: "granted",
            hasBinaryPayload: false,
            binding,
            sequence: 0,
            remainingMs: 10_000,
            canDraft: false,
            home: TASK_HOME,
            environmentId: null,
          },
          null,
        );
        preparations[0].apply(subscriberId, cut, manager);
        preparations[0].opening.confirm({
          kind: "openViewConfirmed",
          hasBinaryPayload: false,
          binding,
          subscriberId,
          cut,
          confirmationId: "graph-confirmation",
          readId: null,
        });
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(40);
      });
      expect(screen.getByText("agent-a → agent-b · a2a_message")).toBeTruthy();
      expect(session.framesOfKind("painted")).toHaveLength(1);
      const summaryStages = readPerfStages(warn.mock.calls);
      const useful = summaryStages.find((s) => s.stage === "useful-paint");
      expect(useful).toBeDefined();
      expect(summaryStages.map((s) => s.stage)).not.toContain("live-paint");

      act(() => {
        vi.advanceTimersByTime(80);
        session.emit(
          {
            kind: "ready",
            hasBinaryPayload: false,
            binding,
            confirmationId: "graph-confirmation",
            canWrite: false,
          },
          null,
        );
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      expect(readPerfStages(warn.mock.calls).map((s) => s.stage)).not.toContain(
        "live-paint",
      );

      act(() => {
        vi.advanceTimersByTime(100);
        state.handle = createTaskHandle();
        view.rerender(renderSlot());
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      const liveStages = readPerfStages(warn.mock.calls);
      const live = liveStages.find((s) => s.stage === "live-paint");
      expect(live).toBeDefined();
      expect(live?.elapsedMs).toBeGreaterThan(useful?.elapsedMs ?? 0);
      view.unmount();
    } finally {
      manager.dispose();
      disposePane?.();
      taskOpen.abandonTaskOpen();
      restoreGeometry();
      warn.mockRestore();
      localStorage.removeItem("traycer:perf:telemetry");
      vi.useRealTimers();
    }
  });

  it("records useful-paint on the deleted summary and delays live-paint until the ordinary deleted entry paints", async () => {
    vi.useFakeTimers();
    localStorage.setItem("traycer:perf:telemetry", "1");
    state.deletedLoading = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const restoreGeometry = installRecordPaintGeometry("[data-deleted-entry]");
    const client = new FakeStreamClient(true);
    const node = makeDeletedArtifactsTileRef(EPIC_ID, HOST_ID);
    const request = createRequest({ kind: "deleted" });
    const preparations: PanePreparation[] = [];
    const prepare = (pane: PanePreparation) => {
      preparations.push(pane);
    };
    const retry = vi.fn();
    const input = {
      request,
      client,
      node,
      epicId: EPIC_ID,
      tileId: "pane-record-opening",
      viewTabId: "tab-record-opening",
      isActive: true,
    };
    let disposePane: (() => void) | undefined;
    try {
      taskOpen.selectRoute(
        {
          epicId: EPIC_ID,
          tabId: "tab-record-opening",
          resource: node.id,
          instance: node.instanceId,
        },
        "link",
      );
      const startedAt = performance.now();
      const renderSlot = () => (
        <div
          data-testid="bound-deleted-pane"
          data-open-bound=""
          data-active="true"
        >
          <OpeningSlot
            startedAt={startedAt}
            journey={1}
            input={input}
            hostId={HOST_ID}
            prepare={prepare}
            render={RecordOpeningSurface}
            retry={retry}
          />
        </div>
      );
      const view = render(renderSlot());
      disposePane = taskOpen.commitOpeningPane({
        element: screen.getByTestId("bound-deleted-pane"),
        epicId: EPIC_ID,
        tabId: "tab-record-opening",
        hostId: HOST_ID,
        node,
      });
      const session = client.sessions[0];
      session.negotiatedSchemaVersion = { major: 1, minor: 0 };
      const binding = { attemptId: "deleted-attempt", viewId: "deleted-view" };
      const subscriberId = "deleted-subscriber";
      const read: OpenViewRead = {
        readId: "deleted-read-1",
        manifestId: null,
        cut: {
          revision: "5".repeat(64),
          anchor: "deleted",
          empty: false,
          window: 0,
        },
      };
      await act(async () => {
        session.emit(
          {
            kind: "reserved",
            hasBinaryPayload: false,
            binding,
            subscriberId,
            readId: read.readId,
            preview: null,
          },
          null,
        );
        session.emit(
          {
            kind: "granted",
            hasBinaryPayload: false,
            binding,
            sequence: 0,
            remainingMs: 10_000,
            canDraft: false,
            home: TASK_HOME,
            environmentId: null,
          },
          null,
        );
        session.emit(
          {
            kind: "read",
            hasBinaryPayload: false,
            binding,
            read,
            material: {
              kind: "deleted",
              text: "Deleted file: report.md",
              truncated: false,
            },
          },
          null,
        );
        await Promise.resolve();
      });
      act(() => {
        session.emit(
          {
            kind: "confirmed",
            hasBinaryPayload: false,
            binding,
            confirmation: {
              kind: "openViewConfirmed",
              hasBinaryPayload: false,
              binding,
              subscriberId,
              cut: read.cut,
              confirmationId: "deleted-confirmation",
              readId: read.readId,
            },
          },
          null,
        );
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      expect(screen.getByText("Deleted file: report.md")).toBeTruthy();
      expect(session.framesOfKind("painted")).toHaveLength(1);
      const summaryStages = readPerfStages(warn.mock.calls);
      const useful = summaryStages.find((s) => s.stage === "useful-paint");
      expect(useful).toBeDefined();
      expect(summaryStages.map((s) => s.stage)).not.toContain("live-paint");

      act(() => {
        vi.advanceTimersByTime(80);
        session.emit(
          {
            kind: "ready",
            hasBinaryPayload: false,
            binding,
            confirmationId: "deleted-confirmation",
            canWrite: false,
          },
          null,
        );
        state.handle = createTaskHandle();
        view.rerender(renderSlot());
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      expect(screen.getByText("Loading deleted artifacts…")).toBeTruthy();
      expect(readPerfStages(warn.mock.calls).map((s) => s.stage)).not.toContain(
        "live-paint",
      );

      act(() => {
        vi.advanceTimersByTime(100);
        state.deletedLoading = false;
        view.rerender(renderSlot());
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(50);
      });
      const liveStages = readPerfStages(warn.mock.calls);
      const live = liveStages.find((s) => s.stage === "live-paint");
      expect(live).toBeDefined();
      expect(live?.elapsedMs).toBeGreaterThan(useful?.elapsedMs ?? 0);
      view.unmount();
    } finally {
      disposePane?.();
      taskOpen.abandonTaskOpen();
      restoreGeometry();
      warn.mockRestore();
      localStorage.removeItem("traycer:perf:telemetry");
      vi.useRealTimers();
    }
  });
});

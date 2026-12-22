// A comment on a canvas tile whose task Traycer cloud holds. The REAL popover
// over the REAL `useArtboardEdit`, with one real `HostClient` and a recording
// transport: a comment on an element with an id saves to the pool, and one on
// an element with no id has the pool write an id into its source first.
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createStore } from "zustand/vanilla";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { epicEditArtboardV10 } from "@traycer/protocol/host/epic/artboard-edit";
import { epicCreateCommentThreadV12 } from "@traycer/protocol/host/epic/contracts";
import {
  BOARD_PATH,
  quotedSelection,
  textSelection,
  realBridge,
  disposeBridges,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerEditorAt,
  typeIntoEditor,
} from "./comment-submit-test-support";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";
const TILE_ID = "tile-1";

const mocks = vi.hoisted(() => ({
  taskClient: null as HostClient<HostRpcRegistry> | null,
}));

// The task's own client: the pool's requester, as on a cloud-served task.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.taskClient,
}));
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useOpenEpicHandle: () => ({
    store: createStore(() => ({ epicId: EPIC_ID, chats: {} })),
  }),
}));
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));

let messenger: MockHostMessenger<HostRpcRegistry>;
let poolClient: HostClient<HostRpcRegistry>;
const onClosed = vi.fn<() => void>();

function storeDraft(overrides: Partial<AnchoredCommentDraft>): void {
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    artifactType: "canvas",
    anchor: {
      kind: "element",
      artboard: BOARD_PATH,
      elementId: null,
      label: "p",
    },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: {
      ...quotedSelection("Hello big world", 6, 9, {
        tid: "t",
        tagName: "p",
        marker: 0,
      }),
      servedSha256: "a".repeat(64),
    },
    retargeted: false,
    ...overrides,
  });
}

function renderPopover(): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AnchoredDraftPopover
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        tileId={TILE_ID}
        hostClient={poolClient}
        onCreated={() => undefined}
        onClosed={onClosed}
        sendToChat={null}
      />
    </QueryClientProvider>,
  );
  typeIntoEditor(composerEditorAt(0), "Needs attention");
  fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
}

beforeEach(() => {
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    "epic.editArtboard": epicEditArtboardV10.schemaVersion,
  });
  const queryClient = new QueryClient();
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": () => {
        throw new Error("the pool was asked to save a thread");
      },
      "epic.editArtboard": () => ({
        ok: true,
        tid: "written-id",
        sha256After: "b".repeat(64),
        splices: [],
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? poolEntry : null),
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  poolClient = spine.createRequesterForHostId(POOL_HOST_ID);
  mocks.taskClient = poolClient;
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  onClosed.mockReset();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAuthStore.setState({ status: "signed-out" });
  mocks.taskClient = null;
});

function sentMethods(): string[] {
  return messenger.calls
    .map((call) => call.method)
    .filter((method) => method !== "epic.listCollaborators");
}

describe("a comment on a canvas tile on Traycer cloud", () => {
  it("retries the same submission after reopening Comment on its canvas element", async () => {
    let threads = 0;
    const host = createKeyedLostAnswerHost("pool", (keyed) => ({
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": keyed("epic.createCommentThread", () => ({
        threadId: `thread-${++threads}`,
      })),
    }));
    onTestFinished(() => host.dispose());
    poolClient = host.requester;
    mocks.taskClient = poolClient;
    host.fates.push("dropped-ambiguous");
    const bridge = realBridge();
    onTestFinished(disposeBridges);
    vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
    const frame = document.createElement("iframe");
    const queryClient = new QueryClient();
    const reopen = () =>
      openFrameCommentDraft({
        epicId: EPIC_ID,
        tileId: TILE_ID,
        artifactType: "canvas",
        selection: {
          ...textSelection(null, { tid: "t" }),
          artifactId: ARTIFACT_ID,
        },
        bridge,
        frame,
        source: null,
        queryClient,
        isCurrent: () => true,
      });
    await reopen();
    renderPopover();
    await waitFor(() => {
      expect(threads).toBe(1);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.submitting,
      ).toBe(false);
    });
    await act(async () => {
      await reopen();
    });
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(host.arrivals).toHaveLength(2);
    expect(threads).toBe(1);
  });

  it("on an element with no id has the pool write one, then sends the thread to the pool on that id", async () => {
    storeDraft({});
    renderPopover();

    await waitFor(() => {
      expect(sentMethods()).toEqual([
        "epic.editArtboard",
        "epic.createCommentThread",
      ]);
    });
    const [edit, thread] = messenger.calls.filter(
      (call) => call.method !== "epic.listCollaborators",
    );
    expect(edit.params).toMatchObject({ edit: { kind: "insert-tid-only" } });
    expect(thread.params).toMatchObject({
      anchor: { kind: "element", elementId: "written-id" },
    });
    for (const call of [edit, thread])
      expect(call.authority.endpoint.hostId).toBe(POOL_HOST_ID);
    expect(screen.queryByTestId("comment-draft-computer-needed")).toBeNull();
  });

  it("on an element with an id sends the thread to the pool", async () => {
    storeDraft({
      anchor: {
        kind: "element",
        artboard: BOARD_PATH,
        elementId: "t",
        label: "p",
      },
    });
    renderPopover();

    await waitFor(() => {
      expect(sentMethods()).toEqual(["epic.createCommentThread"]);
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.createCommentThread")
        ?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
  });
});

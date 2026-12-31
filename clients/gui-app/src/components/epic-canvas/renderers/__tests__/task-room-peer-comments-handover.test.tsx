import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Editor } from "@tiptap/core";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as Y from "yjs";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  editorRelativeToAbsolutePosition,
  editorYjsBinding,
} from "@/editor-core/yjs-editor-positions";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import { createAppQueryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  COMPUTER_HOST_ID,
  bodyDoc,
  openProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { CollabTileBody } from "../collab-tile-body";

vi.mock("@/hooks/host/use-tab-host-client", async () => {
  const { use } = await import("react");
  const { EpicSessionHostClientContext: sessionClient } =
    await import("@/lib/registries/epic-session-registry");
  return { useTabHostClient: () => use(sessionClient) };
});
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));

const NAME = "comment-peer-handover";
const EPIC_ID = `epic-${NAME}`;
const TAB_ID = `tab-${NAME}`;
const ARTIFACT_ID = `spec-${NAME}`;
const TILE_ID = "comment-peer-tile";
const HASH = "a".repeat(64);
const IMAGE_ALT = "Body attachment";
const QUOTE = "quoted phrase";
const TEXT = `A ${QUOTE} stays here`;
const FROM = 3;
const TO = FROM + QUOTE.length;
const THREAD_ADDRESS = {
  epicId: EPIC_ID,
  artifactType: "spec",
  artifactId: ARTIFACT_ID,
} as const;
const HANDOVERS = [
  [POOL_HOST_ID, COMPUTER_HOST_ID],
  [COMPUTER_HOST_ID, POOL_HOST_ID],
];
const noop = (): void => undefined;

function commentPeer(hostId: string) {
  const entry = { ...mockLocalHostEntry, hostId };
  const threadId = `thread-${hostId}`;
  const threads: CommentThreadWire[] = [];
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${hostId}`,
    handlers: {
      "epic.listCommentThreads": () => ({ threads: [...threads] }),
      "epic.createCommentThread": ({ content, quotedText }) => {
        threads.push({
          threadId,
          resolved: false,
          createdAt: 1,
          comments: [
            {
              commentId: "first-comment",
              content,
              createdAt: 1,
              updatedAt: null,
              author: { userId: "synthetic-user", fallbackHandle: null },
            },
          ],
          data: { createdByUserId: "synthetic-user", quotedText },
        });
        return { threadId, commentId: "first-comment" };
      },
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.fetchArtifactAttachment": () => ({
        ok: true,
        bytesBase64: "AQID",
        mediaType: "image/png",
      }),
    },
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: noop },
    findHostById: (candidate) => (candidate === hostId ? entry : null),
    messenger,
  }).createRequester(entry);
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-token",
      identity: {
        userId: "synthetic-user",
        username: "synthetic-user",
        providerHandle: null,
      },
    }),
  );
  return { client, messenger, threadId };
}

function CommentTile({ boundHostId }: { readonly boundHostId: string }) {
  const controller = getEpicSessionController();
  const snapshot = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.readTabSnapshot(EPIC_ID, TAB_ID),
  );
  if (snapshot.handle === null) throw new Error("Expected an open task");
  return (
    <EpicSessionContext.Provider value={snapshot.handle}>
      <EpicSessionHostClientContext.Provider value={snapshot.sessionHostClient}>
        <EpicSessionPresentationContext.Provider
          value={{
            ...snapshot.presentation,
            retry: noop,
            openOnOriginalHost: noop,
          }}
        >
          <TabHostContext.Provider
            value={getEpicSessionHandleHostId(snapshot.handle) ?? boundHostId}
          >
            <CollabTileBody
              node={{
                id: ARTIFACT_ID,
                type: "spec",
                instanceId: TILE_ID,
                name: "Notes",
                hostId: boundHostId,
              }}
              viewTabId={TAB_ID}
              tileId={TILE_ID}
              testId={TILE_ID}
              isActive
            />
          </TabHostContext.Provider>
        </EpicSessionPresentationContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>
  );
}

function tileEditor(): Editor {
  const root = screen
    .getByTestId(TILE_ID)
    .querySelector("[data-artifact-editor]");
  if (root !== null && "editor" in root && root.editor instanceof Editor)
    return root.editor;
  throw new Error("Expected the mounted artifact editor");
}

function expectServedBinding(server: ProofServer) {
  const snapshot = getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID);
  const handle = snapshot.handle;
  if (handle === null) throw new Error("Expected a serving handle");
  const state = handle.store.getState();
  const target = handle.getDisplayedBodyTarget?.(ARTIFACT_ID);
  const fragment = state.getArtifactFragment(ARTIFACT_ID);
  const binding = editorYjsBinding(tileEditor());
  if (
    target === undefined ||
    target === null ||
    fragment === null ||
    fragment.doc === null ||
    binding === null
  )
    throw new Error("Expected a named body bound to the mounted editor");
  expect(snapshot.presentation.kind).toBe("ready");
  expect(snapshot.sessionHostClient?.getActiveHostId()).toBe(server.hostId);
  expect(state.permissionRole).toBe("owner");
  expect(state.hostTransportStatus).toBe("open");
  expect(state.getArtifactBodyAvailability(ARTIFACT_ID)).toBe("ready");
  expect(target.docGuid).toBe(server.guid);
  expect(handle.getBodyTarget?.(ARTIFACT_ID)).toEqual(target);
  expect(state.artifactRooms.attachmentByArtifactId?.[ARTIFACT_ID]).toBe(
    target.attachment,
  );
  expect(binding.doc).toBe(fragment.doc);
  expect(binding.type).toBe(fragment);
  return { handle, binding, target };
}

function appendImage(fragment: Y.XmlFragment): void {
  const image = new Y.XmlElement("image");
  image.setAttribute("src", "attachment.png");
  image.setAttribute("alt", IMAGE_ALT);
  image.setAttribute("attachmentHash", HASH);
  image.setAttribute("mediaType", "image/png");
  fragment.push([image]);
}

async function clickWithMismatchedAttachment(handle: OpenEpicStoreHandle) {
  const submit = screen.getByRole("button", { name: /^Comment/ });
  const composer = composerEditorAt(0);
  const { artifactRooms } = handle.store.getState();
  act(() => {
    // Keep the committed button while the latest projection no longer
    // describes the displayed document.
    handle.store.setState({
      artifactRooms: {
        ...artifactRooms,
        attachmentByArtifactId: {
          ...artifactRooms.attachmentByArtifactId,
          [ARTIFACT_ID]: "replaced-attachment",
        },
      },
    });
    submit.click();
    handle.store.setState({ artifactRooms });
  });
  await waitFor(() =>
    expect(composer.isDestroyed || composer.isEditable).toBe(true),
  );
}

async function openHandover(from: string, to: string) {
  const outgoing = commentPeer(from);
  const successor = commentPeer(to);
  const clients = new Map([
    [from, outgoing.client],
    [to, successor.client],
  ]);
  const scenario = await openProofScenario({
    name: NAME,
    hosts: [
      { hostId: from, minor: 5 },
      { hostId: to, minor: 5 },
    ],
    seed: [TEXT],
    seedPosition: 2,
    openedByApp: new Map(),
    cloudDurability: true,
    resolveHostClient: (hostId) => clients.get(hostId) ?? null,
  });
  const queryClient = createAppQueryClient();
  const runnerHost = createFakeRunnerHost({});
  onTestFinished(() => queryClient.clear());
  const mountTile = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <CommentTile boundHostId={from} />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
  const view = mountTile();
  await waitFor(() => {
    expect(tileEditor().state.doc.textBetween(FROM, TO)).toBe(QUOTE);
    expect(outgoing.messenger.calls).toContainEqual(
      expect.objectContaining({
        method: "epic.listCommentThreads",
        params: THREAD_ADDRESS,
      }),
    );
  });
  act(() => scenario.closeTile());
  act(() => scenario.first.refresh(appendImage, { publishedSeq: 3 }));
  await scenario.settle();
  const source = expectServedBinding(scenario.first);
  expect(source.handle.mountedBodyIds?.()).toContain(ARTIFACT_ID);
  act(() => {
    const editor = tileEditor();
    editor.commands.setTextSelection({ from: FROM, to: TO });
    editor.commands.keyboardShortcut("Mod-Alt-m");
  });
  await screen.findByRole("button", { name: /^Comment/ });
  const draft = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
  if (
    draft === null ||
    draft.bodyRelativeRange === undefined ||
    draft.bodyRelativeRange === null
  )
    throw new Error("Expected a draft captured from the source binding");
  expect(draft).toMatchObject({ tileId: TILE_ID, quotedText: QUOTE });
  expect(draft.bodyDoc).toBe(source.binding.doc);
  expect(
    editorRelativeToAbsolutePosition(
      draft.bodyRelativeRange.from,
      source.binding,
      FROM,
    ),
  ).toBe(FROM);
  expect(
    editorRelativeToAbsolutePosition(
      draft.bodyRelativeRange.to,
      source.binding,
      TO,
    ),
  ).toBe(TO);
  const draftId = draft.draftId;

  async function move(tile: "mounted" | "closed") {
    if (tile === "closed") view.unmount();
    const seed = bodyDoc(ARTIFACT_ID, [TEXT], 6020);
    appendImage(seed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)));
    seed
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .push([new Y.XmlElement("paragraph")]);
    const server = await scenario.moveToNext({
      seed,
      seedPosition: 3,
      receiptFrom: scenario.first,
    });
    if (tile === "mounted") {
      await waitFor(() => {
        const registry = getOpenEpicRegistry();
        const held = registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID);
        expect(server.stream()?.artifactId).toBe(ARTIFACT_ID);
        expect(held?.source ?? registry.peek(EPIC_ID)).toBe(source.handle);
        if (held !== null) expect(held.ownsBinding()).toBe(true);
        expect(editorYjsBinding(tileEditor())?.doc).toBe(source.binding.doc);
      });
    } else {
      await scenario.settle();
      const snapshot = getEpicSessionController().readTabSnapshot(
        EPIC_ID,
        TAB_ID,
      );
      expect(snapshot.sessionHostClient?.getActiveHostId()).toBe(to);
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]?.bodyDoc,
      ).toBe(source.binding.doc);
      mountTile();
    }
    await scenario.settle();
    await screen.findByRole("button", { name: /^Comment/ });
    const served = expectServedBinding(server);
    expect(served.binding.doc).not.toBe(source.binding.doc);
    expect(served.target.attachment).not.toBe(source.target.attachment);
    expect(
      getOpenEpicRegistry().heldArtifactBody(EPIC_ID, ARTIFACT_ID),
    ).toBeNull();
    await waitFor(() => {
      expect(successor.messenger.calls).toContainEqual(
        expect.objectContaining({
          method: "epic.listCommentThreads",
          params: THREAD_ADDRESS,
        }),
      );
    });
    const restored = useCommentThreadsStore.getState().draftByEpicId[EPIC_ID];
    if (
      restored?.bodyRelativeRange === undefined ||
      restored.bodyRelativeRange === null
    )
      throw new Error(
        "Expected a draft with positions on the successor binding",
      );
    expect(restored.draftId).toBe(draftId);
    expect(restored.bodyDoc).toBe(served.binding.doc);
    expect(
      editorRelativeToAbsolutePosition(
        restored.bodyRelativeRange.from,
        served.binding,
        FROM,
      ),
    ).toBe(FROM);
    expect(
      editorRelativeToAbsolutePosition(
        restored.bodyRelativeRange.to,
        served.binding,
        TO,
      ),
    ).toBe(TO);
    return served;
  }

  const creates = () =>
    [outgoing, successor].flatMap(({ messenger }) =>
      messenger.calls
        .filter((call) => call.method === "epic.createCommentThread")
        .map((call) => ({
          hostId: call.authority.endpoint.hostId,
          params: call.params,
        })),
    );

  async function submit(text: string) {
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID],
      ).toBeNull();
      const anchor = screen
        .getByTestId(TILE_ID)
        .querySelector(`[data-thread-id="${successor.threadId}"]`);
      expect(anchor?.textContent).toBe(QUOTE);
    });
    expect(creates()).toEqual([
      {
        hostId: to,
        params: {
          ...THREAD_ADDRESS,
          quotedText: QUOTE,
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          },
        },
      },
    ]);
  }

  return { move, submit, creates, successor };
}

describe("task-room comment peer after a handover", () => {
  useWaitRigHooks();

  beforeEach(() => {
    for (const hostId of [COMPUTER_HOST_ID, POOL_HOST_ID]) {
      recordNegotiatedHostManifest(hostId, {
        "epic.createCommentThread": { major: 1, minor: 3 },
      });
    }
    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: () => "blob:comment-peer" },
      revokeObjectURL: { configurable: true, value: noop },
    });
  });

  afterEach(() => {
    imageBlobCache.clear();
    useCommentThreadsStore.setState(useCommentThreadsStore.getInitialState());
    resetNegotiatedManifests();
  });

  it.each(HANDOVERS)(
    "keeps a typed Markdown draft and creates on %s → %s",
    async (from, to) => {
      const handover = await openHandover(from, to);
      const text = "Keep this draft across the handover";
      typeIntoEditor(composerEditorAt(0), text);
      await handover.move("closed");
      expect(composerEditorAt(0).getText()).toBe(text);
      await handover.submit(text);

      await waitFor(() => {
        expect(
          screen.getByRole("img", { name: IMAGE_ALT }).getAttribute("src"),
        ).toBe("blob:comment-peer");
        expect(handover.successor.messenger.calls).toContainEqual(
          expect.objectContaining({
            method: "epic.fetchArtifactAttachment",
            params: { epicId: EPIC_ID, artifactId: ARTIFACT_ID, hash: HASH },
          }),
        );
      });
    },
  );

  it.each(HANDOVERS)(
    "keeps the mounted tile's list and create on the new peer for %s → %s",
    async (from, to) => {
      const handover = await openHandover(from, to);
      const tile = screen.getByTestId(TILE_ID);
      const editor = tileEditor();
      const { handle } = await handover.move("mounted");
      expect(screen.getByTestId(TILE_ID)).toBe(tile);
      expect(tileEditor()).toBe(editor);
      const text = "Comment from the retained tile";
      typeIntoEditor(composerEditorAt(0), text);
      await clickWithMismatchedAttachment(handle);
      expect(handover.creates()).toHaveLength(0);
      expect(composerEditorAt(0).getText()).toBe(text);
      await handover.submit(text);
    },
  );
});

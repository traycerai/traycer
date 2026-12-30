/**
 * A caret move on a mirrored draft is not an edit: it never outranks the
 * host's delete, survives the host listing the same content again, and
 * reaches the host with the next content edit. Each draft store the mirror
 * covers is driven through a real mirror session.
 */
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import { computerDrafts, mirrorComputer } from "./listing-draft-host";
import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  DraftDocument,
  DraftListTombstone,
  DraftWrite,
} from "@traycer/protocol/host";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { draftDocumentSchema } from "@traycer/protocol/host/drafts/schemas";
import type {
  DesktopJsonValue,
  DesktopPerWindowSnapshot,
} from "@/lib/windows/types";

import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { useAuthStore } from "@/stores/auth/auth-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { sanitizeMarkdownHtml } from "@/lib/composer/markdown-paste";
import { normalizeSliceSoftBreaks } from "@/lib/composer/normalize-soft-breaks";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  acquireDraftMirrorSession,
  applyIncomingDraftDocument,
  captureDraftMirrorApplyLifetime,
  bindLandingAdoptionHost,
  bindComposerDraftHost,
  bindNewChatDraftHost,
  ingestCloudDraftSummary,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  applyComposerHostDocuments,
  composerDraftRememberSynced,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  newChatDraftRememberSynced,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  applyLandingDraftDesktopProjection,
  emptyLandingDraftWorkspaceSnapshot,
  landingDraftRememberSynced,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const HOST_ID = "host-caret";
const DRAFT_ID = "caret-draft";
const ADDRESS = { epicId: "epic-caret", chatId: "chat-caret" };
const LISTED_CARET = { from: 1, to: 1 };
const MOVED_CARET = { from: 3, to: 3 };
const REMOTE_CARET = { from: 2, to: 2 };
const REMOTE_FOLDERS: DraftDocument["workspace"] = {
  ...emptyLandingDraftWorkspaceSnapshot(),
  folders: ["/workspace/remote"],
  primaryPath: "/workspace/remote",
};

type Caret = { readonly from: number; readonly to: number } | null;

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function linkedText(reversed: boolean): JsonContent {
  const attrs = reversed
    ? { title: "reference", href: "https://example.test" }
    : { href: "https://example.test", title: "reference" };
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "linked",
            marks: [{ type: "link", attrs }],
          },
        ],
      },
    ],
  };
}

function constructorNullText(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "wire-valid",
            attrs: { constructor: null },
          },
        ],
      },
    ],
  };
}

function optionalUndefinedText(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "optional attribute",
            attrs: { optional: undefined, visible: true },
          },
        ],
      },
    ],
  };
}

function optionalAttributeHostText(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "optional attribute",
            attrs: { visible: true },
          },
        ],
      },
    ],
  };
}

function parseOrderedListHtml(html: string): JsonContent {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  try {
    const sanitized = sanitizeMarkdownHtml(html);
    if (sanitized === null)
      throw new Error("sanitizeMarkdownHtml returned null");
    const parser = ProseMirrorDOMParser.fromSchema(editor.state.schema);
    const slice = normalizeSliceSoftBreaks(
      parser.parseSlice(sanitized, { preserveWhitespace: false }),
      editor.state.schema,
    );
    editor.view.dispatch(editor.state.tr.replaceSelection(slice));
    return editor.getJSON();
  } finally {
    editor.destroy();
    element.remove();
  }
}

function orderedListStart(content: JsonContent): unknown {
  const list = content.content?.find((node) => node.type === "orderedList");
  if (list === undefined) throw new Error("expected an ordered list");
  return list.attrs?.start;
}

function jsonWireContent(content: JsonContent): JsonContent {
  return JSON.parse(JSON.stringify(content)) as JsonContent;
}

function orderedListWithOptionalStart(
  start: number | null,
  includeStart: boolean,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: includeStart ? { start } : {},
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "ordered item" }],
              },
            ],
          },
        ],
      },
    ],
  };
}

function nestedOwnProtoText(): JsonContent {
  return JSON.parse(
    '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"nested proto","attrs":{"nested":{"__proto__":{"value":"own"}}}}]}]}',
  ) as JsonContent;
}

function orderedText(reverse: boolean): JsonContent {
  const paragraphs: JsonContent[] = [
    { type: "paragraph", content: [{ type: "text", text: "first" }] },
    { type: "paragraph", content: [{ type: "text", text: "second" }] },
  ];
  return { type: "doc", content: reverse ? paragraphs.reverse() : paragraphs };
}

const ROW: Omit<
  Extract<DraftDocument, { readonly kind: "landing" }>,
  "kind" | "target"
> = {
  draftId: DRAFT_ID,
  revision: 7,
  lastTouchedAt: 1,
  workspace: null,
  supersedes: null,
  ownerHostId: HOST_ID,
  origin: "own",
  adoption: { state: "adopted", hostId: HOST_ID },
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
  portable: {
    content: typed("listed"),
    selection: LISTED_CARET,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

/** What a host copy may change on a local draft; absent where not kept. */
interface LocalDraft {
  readonly content: JsonContent | null;
  readonly selection: Caret;
  readonly lastTouchedAt: number;
  readonly generation: number;
  readonly hostRevision?: number;
  readonly revision?: number;
  readonly resetEpoch?: number;
  readonly workspace?: unknown;
}

function landingDraft() {
  return useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === DRAFT_ID);
}

function chatDraft() {
  return useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)];
}

function newChatPatch() {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[
    ADDRESS.epicId
  ];
}

interface MirroredStore {
  readonly name: string;
  readonly document: DraftDocument;
  /** What a mounted composer of this kind binds before the user touches it. */
  readonly mount: () => void;
  readonly moveCaret: () => void;
  /** The next content edit, as this composer's editor makes it. */
  readonly edit: () => void;
  /** The local row or patch, as the store holds it. */
  readonly local: () => LocalDraft | undefined;
  /** Whether this device still holds the listed draft. */
  readonly holdsDraft: () => boolean;
  readonly movedTo: Caret;
}

function newChat(
  name: string,
  moveCaret: () => void,
  movedTo: Caret,
): MirroredStore {
  return {
    name,
    document: {
      ...ROW,
      kind: "new-chat",
      target: { epicId: ADDRESS.epicId, chatId: null, blockId: null },
    },
    mount: () => bindNewChatDraftHost(ADDRESS.epicId, HOST_ID),
    moveCaret,
    edit: () =>
      useNewConversationModalStore
        .getState()
        .setContent(ADDRESS.epicId, typed("edited")),
    local: newChatPatch,
    holdsDraft: () => newChatPatch()?.draftId === DRAFT_ID,
    movedTo,
  };
}

const STORES: ReadonlyArray<MirroredStore> = [
  {
    name: "start-page draft",
    document: {
      ...ROW,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
    },
    mount: () => undefined,
    moveCaret: () =>
      useLandingDraftStore.getState().setDraftSelection(DRAFT_ID, MOVED_CARET),
    edit: () =>
      useLandingDraftStore
        .getState()
        .setDraftContent(
          DRAFT_ID,
          typed("edited"),
          landingDraft()?.selection ?? null,
        ),
    local: landingDraft,
    holdsDraft: () => landingDraft() !== undefined,
    movedTo: MOVED_CARET,
  },
  {
    name: "chat draft",
    document: {
      ...ROW,
      kind: "chat-composer",
      target: { ...ADDRESS, blockId: null },
    },
    mount: () => bindComposerDraftHost(ADDRESS, HOST_ID),
    moveCaret: () =>
      useComposerDraftStore
        .getState()
        .setSelection(ADDRESS, MOVED_CARET, HOST_ID),
    edit: () =>
      useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("edited"), chatDraft()?.selection ?? null),
    local: chatDraft,
    // A chat's row outlives its draft: a host delete empties it.
    holdsDraft: () => {
      const content = chatDraft()?.content;
      return content !== undefined && !isEmptyLandingDraftContent(content);
    },
    movedTo: MOVED_CARET,
  },
  newChat(
    "new-agent draft",
    () =>
      useNewConversationModalStore
        .getState()
        .setSelection(ADDRESS.epicId, MOVED_CARET),
    MOVED_CARET,
  ),
  newChat(
    "new-agent draft whose selection is cleared",
    () =>
      useNewConversationModalStore.getState().clearSelection(ADDRESS.epicId),
    null,
  ),
];

/** A host holding one draft, and the session mirroring it. */
function mirror(list: () => Promise<DraftDocument | DraftListTombstone>) {
  const storeId = checkedLandingHost(HOST_ID);
  const upserts: DraftWrite[] = [];
  // Listed rows and tombstones are applied before the stream is opened.
  const listingApplied = Promise.withResolvers<void>();
  const stream: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  const streamClient: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribeAtVersion: () => {
      listingApplied.resolve();
      return stream;
    },
  } as never;
  const session = acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      getRequestContextUserId: () => "owner-user",
      request: async (method: string, params: unknown) => {
        if (method === "drafts.list") {
          const held = await list();
          return {
            drafts: "kind" in held ? [held] : [],
            tombstones: "kind" in held ? [] : [held],
            storeId,
            snapshotSeq: 1,
            scopeId: null,
          };
        }
        if (method === "drafts.upsert") {
          const { draft } = params as { readonly draft: DraftWrite };
          upserts.push(draft);
          return { draft: { ...ROW, ...draft, revision: 8 } };
        }
        throw new Error(`unexpected ${method}`);
      },
    }) as never,
    streamClient,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return { session, upserts, listingApplied: listingApplied.promise };
}

function resetStores(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "owner-user", username: "owner-user" },
  });
  bindLandingAdoptionHost(null);
  setLandingDraftDesktopProjectionBridge(null);
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useNewConversationModalStore.getState().resetForTests();
  resetLandingDraftRetirementsForTests();
}

describe.each(STORES)("a caret move on a mirrored $name", (store) => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("leaves the host's delete to remove the draft, and writes nothing back", async () => {
    await applyIncomingDraftDocument(store.document);
    expect(store.holdsDraft()).toBe(true);
    store.mount();
    const listing = Promise.withResolvers<DraftListTombstone>();
    const host = mirror(() => listing.promise);

    // The host has deleted the draft; its tombstone is still on the way.
    store.moveCaret();
    listing.resolve({ draftId: DRAFT_ID, revision: 8 });
    await host.listingApplied;
    await host.session.flush([DRAFT_ID]);

    expect(store.holdsDraft()).toBe(false);
    expect(host.upserts).toEqual([]);
  });

  it("writes nothing by itself, and goes with the next content edit", async () => {
    store.mount();
    const host = mirror(() => Promise.resolve(store.document));
    await host.listingApplied;

    store.moveCaret();
    await host.session.flush([DRAFT_ID]);
    expect(store.local()?.selection).toEqual(store.movedTo);
    expect(host.upserts).toEqual([]);

    store.edit();
    await host.session.flush([DRAFT_ID]);
    expect(
      host.upserts.map(({ portable }) =>
        "selection" in portable ? portable.selection : undefined,
      ),
    ).toEqual([store.movedTo]);
  });
});

const [START_PAGE, CHAT, NEW_AGENT] = STORES;

function setStoreContent(store: MirroredStore, content: JsonContent): void {
  switch (store.document.kind) {
    case "landing":
      useLandingDraftStore
        .getState()
        .setDraftContent(DRAFT_ID, content, LISTED_CARET);
      return;
    case "chat-composer":
      useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, content, LISTED_CARET);
      return;
    case "new-chat":
      useNewConversationModalStore
        .getState()
        .setContent(ADDRESS.epicId, content);
      return;
    default:
      throw new Error("expected a mirrored composer draft");
  }
}

function markStoreContentSynced(store: MirroredStore): void {
  const local = store.local();
  if (local === undefined) throw new Error("expected a local draft");
  const hostRevision = local.hostRevision ?? ROW.revision;
  switch (store.document.kind) {
    case "landing":
      landingDraftRememberSynced(DRAFT_ID, hostRevision, local.generation, {
        ownerHostId: HOST_ID,
      });
      return;
    case "chat-composer":
      composerDraftRememberSynced(DRAFT_ID, hostRevision, local.generation, {
        ownerHostId: HOST_ID,
      });
      return;
    case "new-chat":
      newChatDraftRememberSynced(
        DRAFT_ID,
        hostRevision,
        local.generation,
        undefined,
      );
      return;
    default:
      throw new Error("expected a mirrored composer draft");
  }
}

async function applyNewerHostCopy(store: MirroredStore, content: JsonContent) {
  const document = draftDocumentSchema.parse({
    ...store.document,
    revision: store.document.revision + 1,
    lastTouchedAt: 9,
    portable: {
      ...store.document.portable,
      content,
      selection: REMOTE_CARET,
    },
  });
  const host = mirror(() => Promise.resolve(document));
  await host.listingApplied;
  await host.session.flush([DRAFT_ID]);
  return { document, host };
}

describe("same-content setDraftContent selection changes", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("stay selection-only for a mirrored start-page draft", async () => {
    await applyIncomingDraftDocument(START_PAGE.document);
    const localContent = optionalUndefinedText();
    setStoreContent(START_PAGE, localContent);
    markStoreContentSynced(START_PAGE);
    const before = landingDraft();
    if (before === undefined) throw new Error("expected a local landing draft");
    useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT_ID, localContent, MOVED_CARET);

    expect(landingDraft()).toMatchObject({
      selection: MOVED_CARET,
      generation: before.generation,
      syncedGeneration: before.syncedGeneration,
    });
    expect(JSON.stringify(before.content)).toBe(JSON.stringify(localContent));
  });
});

describe.each([START_PAGE, CHAT, NEW_AGENT])(
  "a host listing after a caret move on a mirrored $name",
  (store) => {
    beforeEach(() => {
      installFreshIndexedDb();
      resetStores();
    });

    afterEach(resetStores);

    it.each([
      { listing: "the same revision", revision: ROW.revision },
      { listing: "a newer revision", revision: ROW.revision + 1 },
    ])(
      "keeps the local caret when a reconnect lists the same content at $listing",
      async ({ revision }) => {
        store.mount();
        let listed = store.document;
        const host = mirror(() => Promise.resolve(listed));
        await host.listingApplied;
        store.moveCaret();
        const moved = store.local();
        if (moved === undefined) throw new Error("expected a local draft");

        listed = {
          ...store.document,
          revision,
          lastTouchedAt: 5_000_000_000_000,
        };
        // The bootstrap a reconnect runs.
        await host.session.refresh();

        expect(store.local()).toMatchObject({
          selection: MOVED_CARET,
          lastTouchedAt: Math.max(moved.lastTouchedAt, listed.lastTouchedAt),
          generation: moved.generation,
          ...(moved.revision === undefined ? {} : { revision: moved.revision }),
          ...(moved.resetEpoch === undefined
            ? {}
            : { resetEpoch: moved.resetEpoch }),
        });
      },
    );
  },
);

function remoteCopy(
  store: MirroredStore,
  content: JsonContent,
  workspace: DraftDocument["workspace"],
): DraftDocument {
  if (!("composerMode" in store.document.portable))
    throw new Error("expected a composer draft");
  return {
    ...ROW,
    kind: store.document.kind,
    target: store.document.target,
    revision: 8,
    lastTouchedAt: 5,
    workspace,
    portable: { ...ROW.portable, content, selection: REMOTE_CARET },
  } as DraftDocument;
}

describe("restored landing drafts before their first host listing", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("does not treat a legacy projection caret timestamp as a content edit", async () => {
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const legacyBody = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "legacy body" }],
        },
      ],
    } satisfies DesktopJsonValue;
    const snapshot: DesktopPerWindowSnapshot = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [
        {
          id: DRAFT_ID,
          content: legacyBody,
          selection: LISTED_CARET,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: false,
        },
      ],
      activeLandingDraftId: DRAFT_ID,
    };
    applyLandingDraftDesktopProjection(snapshot);
    bindLandingAdoptionHost(HOST_ID);
    const listing = Promise.withResolvers<DraftDocument>();
    const host = mirror(() => listing.promise);

    useLandingDraftStore.getState().setDraftSelection(DRAFT_ID, MOVED_CARET);
    const beforeListing = landingDraft();
    expect(beforeListing).toMatchObject({
      selection: MOVED_CARET,
      lastTouchedAt: 1,
    });
    listing.resolve({ ...START_PAGE.document, lastTouchedAt: 10 });
    await host.listingApplied;
    await host.session.flush([DRAFT_ID]);

    expect(landingDraft()).toMatchObject({
      content: typed("listed"),
      lastTouchedAt: 10,
    });
    expect(host.upserts).toEqual([]);
  });

  it("keeps an imported edit separately from a different nonempty host copy", async () => {
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const localEdit = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "local edit" }],
        },
      ],
    } satisfies DesktopJsonValue;
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [
        {
          id: DRAFT_ID,
          content: localEdit,
          selection: MOVED_CARET,
          lastTouchedAt: 20,
          settings: null,
          workspace: null,
          closed: false,
        },
      ],
      activeLandingDraftId: DRAFT_ID,
    });
    expect(landingDraft()?.generation).toBe(0);
    bindLandingAdoptionHost(HOST_ID);
    // The imported edit has no base. Its create must conflict with the
    // existing row even though that row was never applied to the editor.
    const computer = {
      ...computerDrafts(HOST_ID, "owner-user"),
      storeId: checkedLandingHost(HOST_ID),
    };
    const original = { ...START_PAGE.document, lastTouchedAt: 10 };
    computer.rows.set(DRAFT_ID, original);
    const host = mirrorComputer(coordinator, computer);
    await host.listed;
    await host.session.flush([DRAFT_ID]);

    const local = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id !== DRAFT_ID);
    if (!local) throw new Error("missing independent draft");
    expect(local.content).toEqual(typed("local edit"));
    await host.session.flush([local.id]);
    expect(computer.rows.get(DRAFT_ID)).toEqual(original);
    expect(computer.rows.size).toBe(2);
    expect(computer.upserts).toHaveLength(1);
    const write = computer.upserts[0];
    if (write.kind !== "landing") throw new Error("expected a landing write");
    expect(write).toMatchObject({
      draftId: local.id,
      revision: 0,
      supersedes: null,
      portable: { content: typed("local edit") },
    });
  });
});

describe.each([START_PAGE, CHAT, NEW_AGENT])(
  "structurally equal content on a mirrored $name",
  (store) => {
    beforeEach(() => {
      installFreshIndexedDb();
      resetStores();
    });

    afterEach(resetStores);

    it("keeps the local caret when only JSON object key order differs", async () => {
      store.mount();
      const first = {
        ...store.document,
        portable: { ...store.document.portable, content: linkedText(false) },
      } as DraftDocument;
      let listed = first;
      const host = mirror(() => Promise.resolve(listed));
      await host.listingApplied;
      store.moveCaret();

      listed = {
        ...first,
        revision: first.revision + 1,
        lastTouchedAt: 5_000_000_000_000,
        portable: { ...first.portable, content: linkedText(true) },
      } as DraftDocument;
      await host.session.refresh();

      expect(store.local()).toMatchObject({
        content: linkedText(false),
        selection: store.movedTo,
        lastTouchedAt: 5_000_000_000_000,
      });
    });

    it("applies a newer copy containing a wire-valid constructor attribute", async () => {
      store.mount();
      const content = constructorNullText();
      const initial = draftDocumentSchema.parse({
        ...store.document,
        portable: { ...store.document.portable, content },
      });
      await applyIncomingDraftDocument(initial);
      const host = mirror(() => Promise.resolve(initial));
      await host.listingApplied;
      store.moveCaret();

      const newer = draftDocumentSchema.parse({
        ...initial,
        revision: initial.revision + 1,
        lastTouchedAt: 9,
        portable: { ...initial.portable, content: constructorNullText() },
      });
      await applyIncomingDraftDocument(newer);

      expect(store.local()).toMatchObject({
        content,
        selection: store.movedTo,
        hostRevision: initial.revision + 1,
      });
    });

    it("keeps the caret when JSON omits a local undefined attribute", async () => {
      store.mount();
      await applyIncomingDraftDocument(store.document);
      const localContent = optionalUndefinedText();
      setStoreContent(store, localContent);
      markStoreContentSynced(store);
      store.moveCaret();
      const before = store.local();
      if (before === undefined) throw new Error("expected a local draft");

      const hostDocument = draftDocumentSchema.parse({
        ...store.document,
        revision: store.document.revision + 1,
        lastTouchedAt: 9,
        portable: {
          ...store.document.portable,
          content: optionalAttributeHostText(),
          selection: REMOTE_CARET,
        },
      });
      const host = mirror(() => Promise.resolve(hostDocument));
      await host.listingApplied;
      await host.session.flush([DRAFT_ID]);

      expect(store.local()).toMatchObject({
        content: optionalAttributeHostText(),
        selection: store.movedTo,
        hostRevision: hostDocument.revision,
        generation: before.generation,
      });
      expect(host.upserts).toEqual([]);
    });

    it("keeps the caret when an empty ordered-list start is JSON-normalized", async () => {
      store.mount();
      await applyIncomingDraftDocument(store.document);
      const localContent = parseOrderedListHtml(
        '<ol start=""><li><p>ordered item</p></li></ol>',
      );
      expect(orderedListStart(localContent)).toBeNaN();
      setStoreContent(store, localContent);
      markStoreContentSynced(store);
      store.moveCaret();

      const hostContent = jsonWireContent(localContent);
      expect(orderedListStart(hostContent)).toBeNull();
      const { document, host } = await applyNewerHostCopy(store, hostContent);

      expect(store.local()).toMatchObject({
        selection: store.movedTo,
        hostRevision: document.revision,
      });
      expect(JSON.stringify(store.local()?.content)).toBe(
        JSON.stringify(hostContent),
      );
      expect(host.upserts).toEqual([]);
    });

    it("applies a genuinely changed ordered-list start from the host", async () => {
      store.mount();
      await applyIncomingDraftDocument(store.document);
      const localContent = parseOrderedListHtml(
        '<ol start=""><li><p>ordered item</p></li></ol>',
      );
      const hostContent = parseOrderedListHtml(
        '<ol start="4"><li><p>ordered item</p></li></ol>',
      );
      expect(orderedListStart(localContent)).toBeNaN();
      expect(orderedListStart(hostContent)).toBe(4);
      setStoreContent(store, localContent);
      markStoreContentSynced(store);
      store.moveCaret();

      const { document } = await applyNewerHostCopy(store, hostContent);

      expect(store.local()).toMatchObject({
        content: hostContent,
        selection: REMOTE_CARET,
        hostRevision: document.revision,
      });
    });

    it("distinguishes explicit null from an omitted ordered-list start", async () => {
      store.mount();
      await applyIncomingDraftDocument(store.document);
      const explicitNull = orderedListWithOptionalStart(null, true);
      const omittedStart = orderedListWithOptionalStart(null, false);
      const localList = explicitNull.content?.[0];
      const hostList = omittedStart.content?.[0];
      expect(localList?.attrs).toHaveProperty("start", null);
      expect(Object.hasOwn(hostList?.attrs ?? {}, "start")).toBe(false);
      setStoreContent(store, explicitNull);
      markStoreContentSynced(store);
      store.moveCaret();

      const { document } = await applyNewerHostCopy(store, omittedStart);

      expect(store.local()).toMatchObject({
        content: omittedStart,
        selection: REMOTE_CARET,
        hostRevision: document.revision,
      });
    });

    it("uses array order when deciding whether content changed", async () => {
      store.mount();
      const initial = draftDocumentSchema.parse({
        ...store.document,
        portable: { ...store.document.portable, content: orderedText(false) },
      });
      await applyIncomingDraftDocument(initial);
      store.moveCaret();

      const changed = draftDocumentSchema.parse({
        ...initial,
        revision: initial.revision + 1,
        lastTouchedAt: 9,
        portable: {
          ...initial.portable,
          content: orderedText(true),
          selection: REMOTE_CARET,
        },
      });
      await applyIncomingDraftDocument(changed);

      expect(store.local()).toMatchObject({
        content: orderedText(true),
        selection: REMOTE_CARET,
        hostRevision: changed.revision,
      });
    });

    it("compares a nested own __proto__ attribute on host copies", async () => {
      store.mount();
      const content = nestedOwnProtoText();
      const initial = draftDocumentSchema.parse({
        ...store.document,
        portable: { ...store.document.portable, content },
      });
      await applyIncomingDraftDocument(initial);
      store.moveCaret();
      const newer = draftDocumentSchema.parse({
        ...initial,
        revision: initial.revision + 1,
        lastTouchedAt: 9,
        portable: {
          ...initial.portable,
          content: nestedOwnProtoText(),
          selection: REMOTE_CARET,
        },
      });
      await applyIncomingDraftDocument(newer);

      expect(store.local()).toMatchObject({
        content,
        selection: store.movedTo,
        hostRevision: newer.revision,
      });
    });

    it("keeps a dirty local edit ahead of an ordinary changed host copy", async () => {
      store.mount();
      await applyIncomingDraftDocument(store.document);
      store.edit();
      const before = store.local();
      if (before === undefined) throw new Error("expected a local edit");

      const changed = draftDocumentSchema.parse({
        ...store.document,
        revision: store.document.revision + 1,
        portable: {
          ...store.document.portable,
          content: typed("host changed"),
          selection: REMOTE_CARET,
        },
      });
      await applyIncomingDraftDocument(changed);

      expect(store.local()).toMatchObject({
        content: typed("edited"),
        generation: before.generation,
      });
    });
  },
);

describe("revision-zero cloud copies on a mirrored landing draft", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("keeps the same-owner frontier against a later stale listing", async () => {
    const startPageDocument = START_PAGE.document;
    if (startPageDocument.kind !== "landing") {
      throw new Error("expected a landing document");
    }
    const landing = {
      ...startPageDocument,
      portable: { ...startPageDocument.portable, content: typed("listed") },
    } satisfies Extract<DraftDocument, { readonly kind: "landing" }>;
    let listed = landing;
    const host = mirror(() => Promise.resolve(listed));
    await host.listingApplied;

    const cloudDocument = {
      ...landing,
      revision: 0,
      origin: "replica",
      lastTouchedAt: 2,
      portable: { ...landing.portable, content: typed("from the cloud") },
    } satisfies Extract<DraftDocument, { readonly kind: "landing" }>;
    const summary: CloudChatSummary = {
      identity: {
        taskId: "scp_CARETDRAFT000000000000000000",
        chatId: DRAFT_ID,
        ownerUserId: "owner-user",
      },
      ownerHostId: HOST_ID,
      createdAt: 1,
      visibility: "private",
      title: null,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256: "ab".repeat(32),
      publishedAt: 1,
      throughRecordSeq: 1,
      isOwnedByViewer: true,
    };
    await ingestCloudDraftSummary({
      hostId: "peer-host",
      readIsCurrent: captureDraftMirrorApplyLifetime(),
      summary,
      document: cloudDocument,
    });
    expect(landingDraft()).toMatchObject({
      origin: "replica",
      hostRevision: landing.revision,
    });
    START_PAGE.moveCaret();
    listed = {
      ...landing,
      revision: landing.revision - 1,
      portable: { ...landing.portable, content: typed("stale") },
    };
    await host.session.refresh();

    expect(landingDraft()).toMatchObject({
      content: typed("from the cloud"),
      selection: MOVED_CARET,
      hostRevision: landing.revision,
    });
  });
});

describe("chat host batches with constructor attributes", () => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("commits a preceding changed row and an equal caret row in one update", async () => {
    const initial = draftDocumentSchema.parse({
      ...CHAT.document,
      portable: {
        ...CHAT.document.portable,
        content: constructorNullText(),
      },
    });
    await applyIncomingDraftDocument(initial);
    CHAT.moveCaret();
    const changedTarget = { ...ADDRESS, chatId: "chat-batch-first" };
    const changed = draftDocumentSchema.parse({
      ...initial,
      draftId: "batch-first",
      revision: 1,
      target: { ...changedTarget, blockId: null },
      portable: { ...initial.portable, content: typed("changed row") },
    });
    const equalCopy = draftDocumentSchema.parse({
      ...initial,
      revision: initial.revision + 1,
      lastTouchedAt: 9,
      portable: { ...initial.portable, content: constructorNullText() },
    });
    let updates = 0;
    const unsubscribe = useComposerDraftStore.subscribe(() => {
      updates += 1;
    });

    try {
      expect(applyComposerHostDocuments([changed, equalCopy])).toEqual([
        chatDraftKey(changedTarget),
        chatDraftKey(ADDRESS),
      ]);
    } finally {
      unsubscribe();
    }

    expect(updates).toBe(1);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(changedTarget)]
        ?.content,
    ).toEqual(typed("changed row"));
    expect(chatDraft()).toMatchObject({
      content: constructorNullText(),
      selection: MOVED_CARET,
      hostRevision: equalCopy.revision,
    });
  });
});

function workspaceWithReorderedFolderMetadata(
  reversed: boolean,
): DraftDocument["workspace"] {
  const remote = {
    path: "/workspace/remote",
    name: "Remote",
    repoIdentifier: null,
    hostId: HOST_ID,
  };
  const other = {
    path: "/workspace/other",
    name: "Other",
    repoIdentifier: null,
    hostId: HOST_ID,
  };
  return {
    folders: ["/workspace/remote", "/workspace/other"],
    folderInfoByPath: reversed
      ? { "/workspace/other": other, "/workspace/remote": remote }
      : { "/workspace/remote": remote, "/workspace/other": other },
    primaryPath: "/workspace/remote",
  };
}

describe.each([START_PAGE, NEW_AGENT])(
  "folder metadata object key order on a mirrored $name",
  (store) => {
    beforeEach(() => {
      installFreshIndexedDb();
      resetStores();
    });

    afterEach(resetStores);

    it("does not reset the caret when the same folder map is reserialized", async () => {
      const initial = {
        ...store.document,
        workspace: workspaceWithReorderedFolderMetadata(false),
      };
      await applyIncomingDraftDocument(initial);
      store.mount();
      let listed = initial;
      const host = mirror(() => Promise.resolve(listed));
      await host.listingApplied;
      store.moveCaret();

      listed = {
        ...initial,
        revision: initial.revision + 1,
        lastTouchedAt: 5,
        workspace: workspaceWithReorderedFolderMetadata(true),
      };
      await host.session.refresh();

      expect(store.local()).toMatchObject({
        selection: store.movedTo,
      });
    });
  },
);

describe.each([
  { store: START_PAGE, changed: "text", text: "remote", workspace: null },
  {
    store: START_PAGE,
    changed: "folders",
    text: "listed",
    workspace: REMOTE_FOLDERS,
  },
  { store: CHAT, changed: "text", text: "remote", workspace: null },
  { store: NEW_AGENT, changed: "text", text: "remote", workspace: null },
  {
    store: NEW_AGENT,
    changed: "folders",
    text: "listed",
    workspace: REMOTE_FOLDERS,
  },
])(
  "a host copy of a mirrored $store.name with different $changed",
  ({ store, text, workspace }) => {
    beforeEach(() => {
      installFreshIndexedDb();
      resetStores();
    });

    afterEach(resetStores);

    it("replaces the clean draft whole, the host's caret included", async () => {
      store.mount();
      let listed = store.document;
      const host = mirror(() => Promise.resolve(listed));
      await host.listingApplied;
      store.moveCaret();

      listed = remoteCopy(store, typed(text), workspace);
      await host.session.refresh();

      expect(store.local()).toMatchObject({
        content: typed(text),
        selection: REMOTE_CARET,
        lastTouchedAt: 5,
        ...(workspace === null ? {} : { workspace }),
      });
    });
  },
);

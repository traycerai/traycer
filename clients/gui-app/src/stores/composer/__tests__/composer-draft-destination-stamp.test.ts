import { afterEach, describe, expect, it } from "vitest";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  detachComposerDraftAfterDispatch,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";

/**
 * A row remembers the destination its editor proved (`draftDestinationId`).
 * Every write a restorer makes to a destination-scoped address carries the
 * stamp, so the opening editor still recognises the row as its own - a row
 * without one is judged by its owner host alone.
 */
const ADDRESS: ChatDraftAddress = {
  epicId: "epic-stamp",
  chatId: "chat-stamp",
  destination: { id: "destination-stamp", isolated: false },
};
const CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "restored" }] },
  ],
};

function annotation(annotationId: string): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId,
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.test",
    pageUrl: "https://example.test/",
    pageTitle: "Page",
    source: {
      kind: "browser",
      tabId: "tab-1",
      sessionId: "session-1",
      origin: "https://example.test",
      pageUrl: "https://example.test/",
      pageTitle: "Page",
    },
    capturedAt: 1,
    comment: "check this",
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageFileName: "capture.png",
    imageHash: "hash-1",
    droppedElementCount: 0,
  };
}

afterEach(() => {
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("draftDestinationId on programmatic writes", () => {
  it("replaceDraft stamps the destination on a new row", () => {
    useComposerDraftStore.getState().replaceDraft(ADDRESS, CONTENT, null);
    expect(readComposerDraftSnapshot(ADDRESS).draftDestinationId).toBe(
      "destination-stamp",
    );
  });

  it("addBrowserAnnotation stamps the row it creates", () => {
    useComposerDraftStore
      .getState()
      .addBrowserAnnotation(ADDRESS, annotation("a1"));
    const row = readComposerDraftSnapshot(ADDRESS);
    expect(row.browserAnnotations).toHaveLength(1);
    expect(row.draftDestinationId).toBe("destination-stamp");
  });

  it("restoreBrowserAnnotations stamps the row it creates", () => {
    useComposerDraftStore
      .getState()
      .restoreBrowserAnnotations(ADDRESS, [annotation("a1")]);
    expect(readComposerDraftSnapshot(ADDRESS).draftDestinationId).toBe(
      "destination-stamp",
    );
  });
});

describe("detachComposerDraftAfterDispatch", () => {
  it("projects an empty row that keeps the destination stamp and none of the submitted identity or sync state", () => {
    useComposerDraftStore.getState().replaceDraft(ADDRESS, CONTENT, null);
    const key = chatDraftKey(ADDRESS);
    // A row that has been to a host, forked from an ancestor and owes
    // deliveries: everything the empty projection must not carry.
    useComposerDraftStore.setState((state) => ({
      drafts: {
        ...state.drafts,
        [key]: {
          ...readComposerDraftSnapshot(ADDRESS),
          ownerHostId: "host-owner",
          origin: "own",
          supersedes: "ancestor-draft",
          hostRevision: 4,
          generation: 7,
          syncedGeneration: 5,
          draftEditId: "edit-7",
          publication: {
            status: "current",
            lastPublishedAt: 1,
            publishedRevision: 4,
            halted: null,
          },
          returnedDraftDeliveries: [
            {
              draftId: "owed-draft",
              target: { hostId: "host-owner", accountId: "account-stamp" },
              sourceChatId: ADDRESS.chatId,
            },
          ],
        },
      },
    }));
    const before = readComposerDraftSnapshot(ADDRESS);
    expect(before).toMatchObject({
      ownerHostId: "host-owner",
      supersedes: "ancestor-draft",
      hostRevision: 4,
      draftEditId: "edit-7",
    });
    expect(before.returnedDraftDeliveries).toHaveLength(1);

    detachComposerDraftAfterDispatch(ADDRESS);

    const after = readComposerDraftSnapshot(ADDRESS);
    expect(after.draftDestinationId).toBe("destination-stamp");
    expect(after.content).not.toEqual(CONTENT);
    expect(after).toMatchObject({
      draftId: null,
      ownerHostId: null,
      origin: null,
      supersedes: null,
      hostRevision: 0,
      generation: 0,
      syncedGeneration: 0,
      publication: null,
      resetEpoch: before.resetEpoch + 1,
    });
    expect(after.draftEditId).toBeUndefined();
    expect(after.returnedDraftDeliveries).toBeUndefined();
  });
});

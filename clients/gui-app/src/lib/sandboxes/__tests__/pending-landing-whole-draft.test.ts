import { afterEach, expect, it } from "vitest";
import { landingTab } from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import { composerDisplayPlainText } from "@/lib/composer/composer-display-plain-text";
import { captureSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { wholeDraftCard } from "@/lib/drafts/__tests__/whole-draft-card";
import {
  applyLandingDraftDesktopProjection,
  collectUnadoptedLandingDrafts,
  landingDraftImageHashes,
  projectLandingDraftForDesktop,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  pendingLandingChatCards,
  pendingLandingConfirmedUnclaimedRecord,
  pendingLandingIssueRecord,
} from "../pending-landing-issue-record";
import { pendingLandingReturnRecord } from "../pending-landing-return-record";
import { pendingLandingSourceContent } from "../pending-landing-source-content";

const owner = "sender";
const image = "a".repeat(64);
const crop = "b".repeat(64);
const chat = { kind: "chat", parentId: null, placement: null };
const landingSource = {
  draftId: "draft",
  windowId: "origin",
  ownershipEpoch: "epoch",
  clearRevision: 2,
};
const editor = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Keep this image" },
        {
          type: "imageAttachment",
          attrs: { id: "original", hash: image, fileName: "original.png" },
        },
      ],
    },
  ],
};

function markedSend(request: unknown) {
  const { content } = captureSubmittedChatJSONContent(editor, null);
  return {
    id: "send",
    userId: owner,
    epicId: "task",
    landingSource,
    sourceMirrorHostId: null,
    request,
    content,
    text: composerDisplayPlainText(content),
    settings: null,
    createdAt: 1,
    epicConfirmed: false,
    delivery: null,
    dispatch: null,
  };
}

const cancel = { saveInDrafts: true, destination: null };

afterEach(resetLandingDraftsForTests);

it.each([
  {
    name: "ordered cards, including a crop shared with the editor",
    cards: [wholeDraftCard(crop), wholeDraftCard(image), wholeDraftCard(null)],
    hashes: [image, crop],
  },
  { name: "the last card removed", cards: [], hashes: [image] },
])(
  "keeps a marked whole draft through reload and Cancel with $name",
  ({ cards, hashes }) => {
    const projection = projectLandingDraftForDesktop(
      landingTab({
        id: landingSource.draftId,
        ownershipEpoch: landingSource.ownershipEpoch,
        content: editor,
        wholeDraftOwnerId: owner,
        wholeDraftAnnotations: cards,
        localContentGeneration: 1,
      }),
    );
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [projection],
      activeLandingDraftId: null,
    });
    const [restored] = useLandingDraftStore.getState().drafts;
    expect(landingDraftImageHashes(restored)).toEqual(hashes);
    expect(collectUnadoptedLandingDrafts()).toEqual([]);
    const send = markedSend({
      ...chat,
      browserAnnotations: restored.wholeDraftAnnotations,
    });
    const issued = pendingLandingIssueRecord(
      JSON.stringify(send),
      "send",
      owner,
      2,
    );
    if (issued === null) throw new Error("The projected send was refused");
    expect(
      pendingLandingSourceContent(
        projectLandingDraftForDesktop(restored).content,
        issued.raw.content,
        null,
        { request: issued.raw.request, accountId: owner },
      ),
    ).toEqual(editor);
    const confirmed = pendingLandingConfirmedUnclaimedRecord(
      JSON.stringify({ ...issued.raw, epicConfirmed: true }),
      "send",
      owner,
      2,
    );
    if (confirmed === null) throw new Error("The confirmation was refused");
    const returned = pendingLandingReturnRecord(
      JSON.stringify({ ...confirmed.raw, returnRequested: cancel }),
      "send",
      owner,
    );
    if (returned === null) throw new Error("The Cancel was refused");
    expect(returned.landingSource).toEqual(landingSource);
    expect(returned.content).toEqual(editor);
    expect(pendingLandingChatCards(returned.raw.request)).toEqual(cards);
  },
);

it("requires the same account, original document and ordered card list", () => {
  const cards = [wholeDraftCard(image), wholeDraftCard(crop)];
  const request = { ...chat, browserAnnotations: cards };
  const source = {
    content: editor,
    wholeDraftOwnerId: owner,
    wholeDraftAnnotations: cards,
  };
  const match = (original: unknown, submitted: unknown, chatRequest: unknown) =>
    pendingLandingSourceContent(original, submitted, null, {
      request: chatRequest,
      accountId: owner,
    });
  const foreign = { ...source, wholeDraftOwnerId: "other" };
  const reordered = { ...chat, browserAnnotations: [...cards].reverse() };
  expect(match(foreign, editor, request)).toBeNull();
  expect(match(source, editor, reordered)).toBeNull();
  expect(match(source, { ...editor, content: [] }, request)).toBeNull();
  expect(match(source, editor, chat)).toBeNull();
  expect(match(editor, editor, { ...chat, browserAnnotations: [] })).toBeNull();
  expect(match(editor, editor, chat)).toEqual(editor);
});

it("refuses lossy cards, extra fields and ordinary mirror ownership", () => {
  const card = wholeDraftCard(crop);
  const send = markedSend({ ...chat, browserAnnotations: [card] });
  for (const changed of [
    { request: { ...chat, browserAnnotations: [card, card] } },
    {
      request: { ...chat, browserAnnotations: [{ ...card, imageHash: null }] },
    },
    { request: { ...chat, browserAnnotations: [{ ...card, extra: true }] } },
    { request: { ...chat, browserAnnotations: [], extra: true } },
    { sourceMirrorHostId: "ordinary" },
    { intro: {} },
  ]) {
    const raw = { ...send, ...changed };
    expect(
      pendingLandingIssueRecord(JSON.stringify(raw), "send", owner, 2),
    ).toBeNull();
    expect(
      pendingLandingReturnRecord(
        JSON.stringify({
          ...raw,
          epicConfirmed: true,
          returnRequested: cancel,
        }),
        "send",
        owner,
      ),
    ).toBeNull();
  }
});

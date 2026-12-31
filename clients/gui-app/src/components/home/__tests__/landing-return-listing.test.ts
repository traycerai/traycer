import "fake-indexeddb/auto";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import { pendingLandingReturnProposal } from "../../../../../desktop/src/electron-main/ipc/pending-landing-return-proposal";
import { parseSavedLandingDrafts } from "../../../../../desktop/src/ipc-contracts/window-state-parsers";
import type { PerWindowLandingDraft } from "../../../../../desktop/src/ipc-contracts/window-types";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import {
  mirrorComputer,
  checkedComputerDrafts,
  CHECKED_DRAFT_MANIFEST,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { expect, it, vi } from "vitest";
import {
  landingDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { landingSaveDigest } from "@/lib/drafts/landing-save-evidence";
import {
  applyLandingHostDocument,
  applyLandingHostDocuments,
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import {
  TEST_HOST_ID,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import { ACCOUNT, DESTINATION } from "./marked-draft-move-desktop.fixture";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

setupLandingComposerActions();

const storeId = "70e92a44-6a36-49cd-8253-7c612b8d72ad";
function listed(revision: number, text: string) {
  return {
    ...landingDocument("source", revision, text),
    mirrorStoreId: storeId,
  };
}
const attempt = listed(8, "submitted");
async function returned(signal: AbortSignal, hostId: string, draftId: string) {
  return installReturn(signal, {
    id: "returned",
    content: { type: "doc" },
    selection: null,
    settings: null,
    workspace: null,
    closed: true,
    lastTouchedAt: 1,
    returnedMirror: {
      kind: "landing-return-v1",
      draftId,
      hostId,
      storeId,
      revision: 7,
      attempt: { revision: 8, digest: landingSaveDigest(attempt) },
    },
  });
}
async function installReturn(
  signal: AbortSignal,
  draft: PerWindowLandingDraft,
) {
  const bound = await openBoundLandingWindow(signal, {
    accountId: ACCOUNT,
    windowId: DESTINATION,
    directory: null,
    bindSends: true,
  });
  const saving = bound.desktop.windows.insertPendingLandingReturn(
    DESTINATION,
    ACCOUNT,
    0,
    draft,
    () => true,
  );
  await bound.desktop.disk.flush();
  expect(await saving).toBe(true);
  return bound;
}
it("checks a fresh computer listing before its first desktop projection", async ({
  signal,
}) => {
  const id = crypto.randomUUID();
  const bound = await returned(signal, TEST_HOST_ID, id);
  const computer = { ...checkedComputerDrafts(TEST_HOST_ID, ACCOUNT), storeId };
  const other = crypto.randomUUID();
  for (const draftId of [id, other]) {
    computer.rows.set(draftId, {
      ...landingDocument(draftId, 6, "older text"),
      ownerHostId: TEST_HOST_ID,
      adoption: { state: "adopted", hostId: TEST_HOST_ID },
    });
  }
  recordNegotiatedHostManifest(TEST_HOST_ID, CHECKED_DRAFT_MANIFEST);
  mirror.bindLandingAdoptionHost(TEST_HOST_ID);
  const host = mirrorComputer(mirror, computer);
  bound.beforeClose(host.release);
  await host.listed;
  await flushLandingDraftProjection();
  const projected = bound.desktop.windows
    .get(DESTINATION)
    .landingDrafts.map((row) => row.id);
  expect(projected).toContain(other);
  expect(projected).not.toContain(id);
  expect(computer.rows.has(id)).toBe(true);
});

const source = () =>
  useLandingDraftStore.getState().drafts.find((row) => row.id === "source");

function proposedReturn(
  baseRevision: number | undefined,
  outstandingDigest: string | undefined,
) {
  const hostId = "host-owner";
  const raw = JSON.stringify({
    ...pendingSend({ userId: ACCOUNT, epicConfirmed: false, dispatch: null }),
    sourceMirrorHostId: hostId,
    returnRequested: { saveInDrafts: true, destination: null },
    landingSource: {
      draftId: "source",
      windowId: "writer",
      ownershipEpoch: null,
      clearRevision: 0,
      sentLanding: {
        accountId: ACCOUNT,
        hostId,
        landing: {
          storeId,
          baseRevision,
          outstandingDigest,
          expectedRevision: 8,
          operationId: "f2661777-1221-49d8-88f9-c99049663fb6",
          contentFingerprint: "submitted",
        },
      },
    },
  });
  const record = pendingLandingReturnRecord(raw, "send-1", ACCOUNT);
  if (!record) throw new Error("Invalid pending return");
  const proposal = pendingLandingReturnProposal(record, "returned", 1);
  if (!proposal) throw new Error("Missing returned draft");
  return proposal.draft;
}

// Each row fixes the expected revision at 8. Only a confirmed base can
// suppress a peer by number. An attempted write must match in full.
const valid = landingSaveDigest(attempt);
const malformed = "z".repeat(64);
for (const [base, absent, digested, invalid] of [
  [undefined, "fallback", "digest", "fallback"],
  [8, "cutoff", "fallback", "fallback"],
  [7, "fallback", "digest", "fallback"],
  [6, "fallback", "fallback", "fallback"],
  [9, "fallback", "fallback", "fallback"],
] as const) {
  for (const [kind, digest, outcome] of [
    ["absent", undefined, absent],
    ["valid", valid, digested],
    ["malformed", malformed, invalid],
  ] as const) {
    it(`return evidence with base ${base ?? "absent"} and ${kind} digest uses ${outcome}`, async ({
      signal,
    }) => {
      const draft = proposedReturn(base, digest);
      await installReturn(signal, draft);
      if (outcome === "digest") {
        expect(draft.returnedMirror).toMatchObject({
          revision: base ?? 0,
          attempt: { revision: 8, digest: valid },
        });
        if (base === 7) {
          applyLandingHostDocuments([listed(7, "old base")]);
          expect(source()).toBeUndefined();
        }
        applyLandingHostDocuments([attempt]);
        expect(source()).toBeUndefined();
      } else if (outcome === "cutoff") {
        expect(draft.returnedMirror?.revision).toBe(8);
      }
      applyLandingHostDocuments([listed(8, "peer edit")]);
      if (outcome === "cutoff") {
        expect(source()).toBeUndefined();
        applyLandingHostDocuments([listed(9, "later edit")]);
        expect(source()?.content).toEqual(typed("later edit"));
      } else {
        expect(source()?.content).toEqual(typed("peer edit"));
      }
      if (outcome === "fallback") expect(draft.returnedMirror).toBeUndefined();
    });
  }
}

it("keeps an earlier row when the attempted write has no known base", async ({
  signal,
}) => {
  await installReturn(signal, proposedReturn(undefined, valid));
  applyLandingHostDocuments([listed(7, "peer edit")]);
  expect(source()?.content).toEqual(typed("peer edit"));
});

it("lists the base alongside a saved return with a malformed attempt", async ({
  signal,
}) => {
  const [draft] = parseSavedLandingDrafts([
    {
      id: "returned",
      content: { type: "doc" },
      selection: null,
      settings: null,
      workspace: null,
      closed: true,
      lastTouchedAt: 1,
      returnedMirror: {
        kind: "landing-return-v1",
        draftId: "source",
        hostId: "host-owner",
        storeId,
        revision: 7,
        attempt: { revision: 8, digest: "z".repeat(64) },
      },
    },
  ]);
  expect(draft).toMatchObject({ id: "returned", closed: true });
  await installReturn(signal, draft);
  applyLandingHostDocuments([listed(7, "base text")]);
  expect(source()?.content).toEqual(typed("base text"));
});

it("rejects the returned source before a batch or stream can create a passive row", async ({
  signal,
}) => {
  const bound = await returned(signal, "host-owner", attempt.draftId);
  const other = landingDocument("other", 2, "unrelated");
  applyLandingHostDocuments([listed(6, "earlier text"), other]);
  await flushLandingDraftProjection();
  expect(source()).toBeUndefined();
  expect(
    bound.desktop.windows
      .get(DESTINATION)
      .landingDrafts.map((row) => row.id)
      .sort(),
  ).toEqual(["other", "returned"]);
  const base = listed(7, "old base");
  expect(applyLandingHostDocument(base, base.portable.content)).toBe(false);
  expect(applyLandingHostDocument(attempt, attempt.portable.content)).toBe(
    false,
  );
  expect(source()).toBeUndefined();
});

it("keeps an edit in a competing row when a delayed older listing follows it", async ({
  signal,
}) => {
  const bound = await returned(signal, "host-owner", attempt.draftId);
  applyLandingHostDocuments([listed(8, "another writer")]);
  const actions = useLandingDraftStore.getState();
  actions.openDraft("source");
  actions.setDraftContent("source", typed("local edit"), null);
  applyLandingHostDocuments([listed(6, "older text")]);
  await flushLandingDraftProjection();
  await bound.desktop.disk.flush();
  expect(source()?.content).toEqual(typed("local edit"));
  expect(
    bound.desktop.windows
      .get(DESTINATION)
      .landingDrafts.find((row) => row.id === "source")?.content,
  ).toEqual(typed("local edit"));
});

for (const [reason, doc] of [
  ["another writer won revision eight", listed(8, "another edit")],
  [
    "only the close state changed",
    { ...attempt, portable: { ...attempt.portable, closed: true } },
  ],
  ["a later revision", listed(9, "submitted")],
  [
    "a replacement store",
    {
      ...attempt,
      revision: 6,
      mirrorStoreId: "7a7421ac-bbcc-4944-ade5-3b83678a61e6",
    },
  ],
  ["no store proof", landingDocument("source", 6, "submitted")],
] as const)
  it(
    "preserves the relisted row when there is " + reason,
    async ({ signal }) => {
      await returned(signal, "host-owner", attempt.draftId);
      applyLandingHostDocuments([doc]);
      expect(source()?.content).toEqual(doc.portable.content);
    },
  );

it("a renderer with an older main sends the original admission request", async ({
  signal,
}) => {
  const bound = await returned(signal, "host-owner", attempt.draftId);
  const call = bound.sends.call.bind(bound.sends);
  const spy = vi.spyOn(bound.sends, "call").mockImplementation((request) => {
    const answer = call(request);
    if (answer.kind !== "retirement-view") return answer;
    const { landingReturns: _version, ...legacy } = answer;
    return legacy;
  });
  installDesktopLandingSends(bound.sends);
  applyLandingHostDocuments([attempt]);
  expect(source()?.content).toEqual(typed("submitted"));
  expect(
    spy.mock.calls
      .map(([req]) => req)
      .filter((req) => req.kind === "check-draft"),
  ).toContainEqual({ kind: "check-draft", draftId: "source" });
  expect(spy.mock.calls.some(([req]) => "includeReturns" in req)).toBe(false);
});

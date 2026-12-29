import * as retirements from "../landing-draft-retirement";
import { landingAuthoredDigest } from "../landing-authored-digest";
import { CLOUD_DRAFT_STORE_ID } from "../draft-place";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  landingDraftContentFingerprint,
  type SentLanding,
} from "@traycer-clients/shared/landing-send-operations";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import * as mirror from "../draft-mirror-coordinator";
import {
  completeLandingDraftDelete,
  resetLandingDraftRetirementsForTests,
  retirePhoneLandingSend,
  sentLandingVersion,
} from "../landing-draft-retirement";
import { landingSaveDigest } from "../landing-save-evidence";
import {
  registerPersonalDraftComputers,
  forgetDraftComputers,
} from "./draft-computers";
import {
  landingDocument,
  OWNER_HOST_ID,
  typed,
} from "./draft-listing-test-support";
import {
  checkedComputerDrafts,
  computerDrafts,
  mirrorComputer,
} from "./listing-draft-host";

const id = "sent-start";
const storeId = "246add78-431b-4fe5-83f6-8d93a7f34f46";
const accountId = "user-1";
const submitted = landingDocument(id, 2, "fix");
const newer = landingDocument(id, 3, "fix login today");
const rows = () => useLandingDraftStore.getState().drafts;
function signIn() {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: accountId, username: accountId },
  });
  registerPersonalDraftComputers(accountId, [OWNER_HOST_ID]);
}
beforeEach(installDraftStorageLock);
beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  signIn();
});
afterEach(() => {
  mirror.resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  resetNegotiatedManifests();
  forgetDraftComputers();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.getState().setSignedOut();
});
function send(
  mode: "checked" | "unchecked" | "pending" | "foreign" | "cloud" | "legacy",
) {
  const cloud = mode === "foreign" || mode === "cloud";
  const ownerStore = mode === "unchecked" ? null : storeId;
  const sent: SentLanding = {
    hostId: OWNER_HOST_ID,
    accountId,
    landing: {
      storeId: cloud ? CLOUD_DRAFT_STORE_ID : ownerStore,
      ...(mode === "legacy" || cloud ? { route: mode } : {}),
      ...(mode === "legacy" || mode === "foreign"
        ? { contentDigest: landingAuthoredDigest(submitted) }
        : {}),
      ...(mode === "foreign" ? { boundRevision: 2 } : {}),
      expectedRevision:
        mode === "unchecked" || mode === "foreign" ? null : submitted.revision,
      operationId: crypto.randomUUID(),
      contentFingerprint: landingDraftContentFingerprint(
        submitted.portable.content,
      ),
      ...(mode === "pending"
        ? { outstandingDigest: landingSaveDigest(submitted) }
        : {}),
    },
  };
  retirePhoneLandingSend(id, sent);
  completeLandingDraftDelete(id);
  expect(sentLandingVersion(id)).toEqual(sent);
}
async function list(
  documents: readonly DraftDocument[],
  activeStore: string | null,
) {
  recordNegotiatedHostManifest(OWNER_HOST_ID, {
    "drafts.list": { major: 2, minor: activeStore === null ? 1 : 2 },
  });
  const computer = {
    ...computerDrafts(OWNER_HOST_ID, accountId),
    storeId: activeStore,
  };
  for (const draft of documents) computer.rows.set(draft.draftId, draft);
  const { session, emitFrame, calls, listed } = mirrorComputer(
    mirror,
    computer,
  );
  await listed;
  return { session, emit: emitFrame, calls };
}
it("leaves no draft for one person sending while the last save is still being acknowledged", async () => {
  send("pending");
  const { session, calls } = await list([submitted], storeId);
  await session.refresh();
  expect(rows()).toEqual([]);
  expect(calls.map(({ method }) => method)).toEqual([
    "drafts.list",
    "drafts.list",
  ]);
});
it.each(["checked", "unchecked"] as const)(
  "shows a different listed version once through restart (%s)",
  async (mode) => {
    send(mode);
    const current = mode === "checked" ? storeId : null;
    const { session, calls } = await list([newer], current);
    expect(rows()).toMatchObject([
      { content: typed("fix login today"), supersedes: null },
    ]);
    const local = rows()[0].id;
    expect(local).not.toBe(id);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    await session.refresh();
    expect(rows().map((row) => row.id)).toEqual([local]);
    expect(calls.every(({ method }) => method === "drafts.list")).toBe(true);
    mirror.resetDraftMirrorCoordinatorForTests();
    useAuthStore.getState().setSignedOut();
    signIn();
    await useLandingDraftStore.persist.rehydrate();
    expect(rows().map((row) => row.id)).toEqual([local]);
    await list([newer], current);
    expect(rows()).toMatchObject([
      { id: local, content: typed("fix login today") },
    ]);
  },
);
it("hides only the submitted text on an older host and keeps a later stream edit", async () => {
  send("unchecked");
  const { emit } = await list([submitted], null);
  expect(rows()).toEqual([]);
  emit({
    kind: "upsert",
    draftId: id,
    revision: newer.revision,
    storeSeq: 1,
    draft: newer,
    hasBinaryPayload: false,
  });
  await vi.waitFor(() =>
    expect(rows()).toMatchObject([{ content: typed("fix login today") }]),
  );
});
it("leaves the same draft ID and revision in a replacement store untouched", async () => {
  send("checked");
  const sent = sentLandingVersion(id);
  if (!sent) throw new Error("missing sent version");
  recordNegotiatedHostManifest(OWNER_HOST_ID, {
    "drafts.list": { major: 2, minor: 2 },
    "drafts.deleteChecked": { major: 1, minor: 1 },
  });
  const computer = checkedComputerDrafts(OWNER_HOST_ID, accountId);
  computer.rows.set(id, submitted);
  const { calls, listed } = mirrorComputer(mirror, computer);
  await listed;
  expect(await mirror.deleteDeliveredLandingDraft(sent, id, null)).toBe(
    "failed",
  );
  expect(
    calls.filter(({ method }) => method === "drafts.deleteChecked"),
  ).toMatchObject([
    { params: { draftId: id, expectedRevision: submitted.revision, storeId } },
  ]);
  expect(computer.deletes).toEqual([]);
  expect(computer.rows.get(id)).toEqual(submitted);
});

it("keeps a different write at the outstanding revision", async () => {
  send("pending");
  await list([{ ...newer, revision: 2 }], storeId);
  expect(rows()).toMatchObject([{ content: typed("fix login today") }]);
});
it("keeps a later return to the same text on a checked host", async () => {
  send("checked");
  await list([{ ...submitted, revision: 4 }], storeId);
  expect(rows()).toMatchObject([{ content: typed("fix") }]);
});

it.each(["foreign", "cloud", "legacy"] as const)(
  "keeps the other device's revision after a %s Send",
  async (mode) => {
    send(mode);
    await list([newer], mode === "legacy" ? storeId : CLOUD_DRAFT_STORE_ID);
    expect(rows()).toMatchObject([
      { content: typed("fix login today"), closedOnThisDevice: true },
    ]);
  },
);
it.each([submitted, newer])(
  "keeps a replica whose original folders were not available",
  async (listed) => {
    const target: SentLanding = {
      accountId,
      hostId: OWNER_HOST_ID,
      landing: {
        route: "foreign",
        storeId: CLOUD_DRAFT_STORE_ID,
        expectedRevision: null,
        operationId: crypto.randomUUID(),
        contentDigest: landingAuthoredDigest(submitted),
        contentFingerprint: landingDraftContentFingerprint(
          submitted.portable.content,
        ),
      },
    };
    retirePhoneLandingSend(id, target);
    const { calls } = await list([listed], storeId);
    expect(rows()).toMatchObject([{ content: listed.portable.content }]);
    expect(new Set(calls.map(({ method }) => method))).toEqual(
      new Set(["drafts.list"]),
    );
  },
);

it("suppresses a later own echo with unchanged authored fields", async () => {
  send("legacy");
  await list([{ ...submitted, lastTouchedAt: 100, revision: 3 }], storeId);
  expect(rows()).toEqual([]);
});
it("preserves the other device's folder change on the same text", async () => {
  send("legacy");
  await list(
    [
      {
        ...submitted,
        workspace: {
          folders: ["/new"],
          primaryPath: "/new",
          folderInfoByPath: {},
        },
      },
    ],
    storeId,
  );
  expect(rows()).toMatchObject([{ workspace: { folders: ["/new"] } }]);
});
it("a repeated listing cannot overwrite the local copy after typing", async () => {
  send("checked");
  const { session } = await list([newer], storeId);
  const local = rows()[0].id;
  useLandingDraftStore
    .getState()
    .setDraftContent(local, typed("edited here"), null);
  await session.refresh();
  expect(rows()).toMatchObject([{ id: local, content: typed("edited here") }]);
});

it.each(["base", "own", "other", "outstanding"] as const)(
  "checks both the base and the outstanding write (%s)",
  async (lane) => {
    const base = landingDocument(id, 1, "base");
    const outstanding = landingDocument(id, 2, "autosaved before the press");
    const candidate = lane === "base" ? base : submitted;
    const current = lane === "outstanding" ? outstanding : candidate;
    const listed =
      lane === "other"
        ? { ...candidate, revision: 1, portable: newer.portable }
        : current;
    send("pending");
    const target = sentLandingVersion(id);
    if (!target) throw new Error("Missing submitted version");
    const sent = {
      ...target,
      landing: {
        ...target.landing,
        contentDigest: landingAuthoredDigest(submitted),
        outstandingDigest: landingSaveDigest(outstanding),
        baseRevision: base.revision,
        baseDigest: landingAuthoredDigest(base),
      },
    };
    const receipt = vi
      .spyOn(retirements, "sentLandingVersion")
      .mockImplementation((draftId) => (draftId === id ? sent : null));
    try {
      await list([listed], storeId);
      expect(rows().map((row) => row.content)).toEqual(
        lane === "other" ? [newer.portable.content] : [],
      );
    } finally {
      receipt.mockRestore();
    }
  },
);

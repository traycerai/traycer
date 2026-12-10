import { describe, expect, it } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import { landingDraftRetirementKey } from "@/lib/persist/legacy-landing-draft-retirements";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  composerSurface,
  HOST_ID,
  LANDING_ID,
  landingSurface,
  openBrowserWindow,
  savedStorageNames,
} from "./draft-edit-account.fixture";

const HASH_A = accountBucketHash(ACCOUNT_A);

function savedReceipt(): unknown {
  const raw = window.localStorage.getItem(
    landingDraftRetirementKey(LANDING_ID),
  );
  if (raw === null) throw new Error("no retirement receipt is saved");
  return JSON.parse(raw);
}

/** A deletes a landing draft with no mirror to tell, so the delete is owed. */
async function leaveLandingDeleteOwedByA(): Promise<void> {
  const author = await openBrowserWindow(ACCOUNT_A);
  landingSurface.type(author, "deleted by a");
  author.landing.useLandingDraftStore.getState().deleteDraft(LANDING_ID);
  expect(savedReceipt()).toMatchObject({
    hostId: HOST_ID,
    pendingDelete: true,
    editAccount: HASH_A,
  });
  author.close();
}

describe("a browser landing delete one account owes", () => {
  it.each([
    { name: "replays its listing", supportsDrafts: true },
    { name: "gives the host up as lacking drafts", supportsDrafts: false },
  ])(
    "stays owed when another account's session $name",
    async ({ supportsDrafts }) => {
      await leaveLandingDeleteOwedByA();

      const other = await openBrowserWindow(ACCOUNT_B);
      other.host.supportsDrafts = supportsDrafts;
      await other.connect();
      expect(other.removals()).toEqual([]);
      expect(savedReceipt()).toMatchObject({
        pendingDelete: true,
        editAccount: HASH_A,
      });
      other.close();

      const author = await openBrowserWindow(ACCOUNT_A);
      await author.connect();
      expect(author.removals()).toEqual([
        { method: "drafts.delete", draftId: LANDING_ID, owner: ACCOUNT_A },
      ]);
    },
  );

  it("names no account once it is settled", async () => {
    await leaveLandingDeleteOwedByA();

    const author = await openBrowserWindow(ACCOUNT_A);
    await author.connect();

    expect(savedReceipt()).toMatchObject({ pendingDelete: false });
    expect(savedStorageNames(HASH_A)).toBe(false);
  });
});

describe("a submitted chat draft's delete one account owes", () => {
  it("is sent only by that account's session, and holds the id until then", async () => {
    const author = await openBrowserWindow(ACCOUNT_A);
    composerSurface.type(author, "sent by a");
    const { draftId } = composerSurface.row(author);
    composerSurface.mount(author);
    await author.mirror.submitComposerDraft(ADDRESS);
    author.close();

    const other = await openBrowserWindow(ACCOUNT_B);
    composerSurface.mount(other);
    await other.connect();
    await other.mirror.retrySubmittedDraftDelete(draftId);
    // The retired id comes back into the composer, and B types into it.
    other.composer.restoreComposerDraftIdentity(
      ADDRESS,
      {
        draftDeliveries: [
          {
            draftId,
            target: { hostId: HOST_ID, accountId: ACCOUNT_B },
            sourceChatId: ADDRESS.chatId,
          },
        ],
      },
      ACCOUNT_B,
    );
    composerSurface.type(other, "typed by b");
    expect(composerSurface.row(other)).toMatchObject({ draftId, dirty: true });
    await other.mirror.flushDraftMirrorSessions([draftId]);
    expect(other.removals()).toEqual([]);
    expect(other.upserts()).toEqual([]);
    other.close();

    const returned = await openBrowserWindow(ACCOUNT_A);
    await returned.connect();
    expect(returned.removals()).toEqual([
      { method: "drafts.delete", draftId, owner: ACCOUNT_A },
    ]);
  });
});

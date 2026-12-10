import { describe, expect, it } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  doc,
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
  type DraftWindow,
} from "./durable-drafts.fixture";

const HASH_A = accountBucketHash(ACCOUNT_A);

/** The window's own draft mirror, listening, with `account` signed in. */
async function signInWindow(account: string) {
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: account, username: account },
  });
  return mirror;
}

describe.each([
  {
    surface: "chat composer",
    type: (window: DraftWindow) =>
      window.composer.useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, doc("unsent by a"), null),
    account: (window: DraftWindow) =>
      window.composer.useComposerDraftStore.getState().drafts[
        chatDraftKey(ADDRESS)
      ]?.editAccount,
  },
  {
    surface: "new agent",
    type: (window: DraftWindow) =>
      window.newConversations.useNewConversationModalStore
        .getState()
        .setContent(ADDRESS.epicId, doc("unsent by a")),
    account: (window: DraftWindow) =>
      window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId[ADDRESS.epicId]?.editAccount,
  },
])("an unsent $surface draft main serves another account", (surface) => {
  it("keeps the account it arrived with", async () => {
    const main = await launchMain();
    const author = await openDraftWindow(main, "w1");
    await signInWindow(ACCOUNT_A);
    surface.type(author);
    await main.flush();

    const other = await openDraftWindowLateAttach(main, "w2", () => undefined);
    await signInWindow(ACCOUNT_B);
    expect(surface.account(other.window)).toBeUndefined();
    await other.attach();

    expect(surface.account(other.window)).toBe(HASH_A);
  });
});

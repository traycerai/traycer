import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import { useBotDraftsStore } from "@/stores/bots/bot-drafts-store";

/**
 * Whether the drafts store holds the drafts of the identity signed in now.
 * The store changes owner as the outgoing account retires, in an effect that
 * runs after the account changed (`BotDraftsPersistLifecycleBridge`); until
 * then it holds the outgoing account's, and then, until the read of the
 * incoming account's own stored drafts ends, none of its, so the bot tab
 * shows none of it (`BotTabSurface`). The tab waits for their text only: a
 * box whose stored draft names images still being read back waits on its own
 * (`boxesReading`), so an image read that never ends holds that box, never
 * the tab. A sign-in attempt in flight, or a sign-out on any cause but
 * `retired`, keeps the identity it started from, as the bridge does
 * (`useAuthIdentityTransition`), and waits as it does for the read of that
 * identity's own drafts.
 */
export function useBotDraftsAdmitted(): boolean {
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // The cause, not the named account: a retirement main has not named yet
  // deletes nothing, but it is still a retirement, and the tab shows none of
  // the outgoing account's drafts while it waits.
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  const owner = useBotDraftsStore((state) => state.owner);
  const ownDraftsRead = useBotDraftsStore((state) => state.ownDraftsRead);
  if (
    status === "signing-in" ||
    (status === "signed-out" && signedOutCause !== "retired")
  ) {
    return owner === null || ownDraftsRead;
  }
  if (!admitsLocalPlane(status)) return owner === null;
  return owner !== null && owner.userId === userId && ownDraftsRead;
}

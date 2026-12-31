/**
 * The website with a Local Storage that is really full, around the real stores,
 * the real notice and the real mirror session of a fake computer.
 */
import { expect } from "vitest";
import { toast } from "sonner";
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  computerDrafts,
  mirrorComputer,
  type ComputerDrafts,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { landingDraftKey } from "@/lib/persist/keys";
import { tellUnsavedDraftsChange } from "@/lib/persist/phone-draft-commits";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import { useAuthStore } from "@/stores/auth/auth-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

export const USER = "full-storage-user";
const HOST = "full-storage-computer";
export const FILLER = "unrelated-origin-data";
const NOTICE = "phone-draft-save-failed";

export function signIn(userId: string | null): void {
  useAuthStore.setState(
    userId === null
      ? { status: "signed-out", profile: null, contextMetadata: null }
      : {
          status: "signed-in",
          profile: { userId, userName: userId, email: "" },
          contextMetadata: { userId, username: userId },
        },
  );
}

/** Takes all the room there is, to the last character. */
export function fillStorage(): void {
  let filled = window.localStorage.getItem(FILLER) ?? "";
  for (let step = 4_194_304; step >= 1; step = Math.floor(step / 2)) {
    try {
      window.localStorage.setItem(FILLER, filled + "x".repeat(step));
      filled += "x".repeat(step);
    } catch {
      // Half of it can still fit.
    }
  }
  expect(() => window.localStorage.setItem(FILLER, `${filled}x`)).toThrow();
}

export const notice = () => toast.getToasts().find(({ id }) => id === NOTICE);

export function pressRetry(): void {
  const shown = notice();
  if (shown === undefined || !("action" in shown)) throw new Error("no notice");
  const { action } = shown;
  if (typeof action !== "object" || action === null || !("onClick" in action))
    throw new Error("the notice has no Retry");
  Reflect.apply(action.onClick, action, [
    new MouseEvent("click", { cancelable: true }),
  ]);
}

export const stored = (id: string): string =>
  window.localStorage.getItem(
    landingDraftRowKey(landingDraftKey(USER), id, false),
  ) ?? "";

export const drafts = () => useLandingDraftStore.getState();

export const textOf = (id: string): string =>
  JSON.stringify(drafts().drafts.find((draft) => draft.id === id)?.content);

export function type(id: string, text: string): void {
  const runtime = draftRuntimeRegistry.getOrHydrate(id);
  if (runtime === null) throw new Error("the draft has no editor");
  runtime.setSnapshot(typed(text), null);
  runtime.flush();
}

export async function connect(rows: ComputerDrafts["rows"]) {
  coordinator.bindLandingAdoptionHost(HOST);
  const computer = {
    ...computerDrafts(HOST, USER),
    storeId: checkedLandingHost(HOST),
    rows,
  };
  const { session, listed, release } = mirrorComputer(coordinator, computer);
  await listed;
  return { computer, session, disconnect: release };
}

export function reset(): void {
  coordinator.bindLandingAdoptionHost(null);
  coordinator.resetDraftMirrorCoordinatorForTests();
  window.localStorage.clear();
  // As a clear of the local data does, this ends what earlier cases left.
  window.localStorage.setItem(phoneDraftLifetimeKey, crypto.randomUUID());
  tellUnsavedDraftsChange();
  draftRuntimeRegistry.resetForTesting();
  signIn(null);
  resetLandingDraftsForTests();
  resetLandingDraftRetirementsForTests();
  toast.dismiss();
}

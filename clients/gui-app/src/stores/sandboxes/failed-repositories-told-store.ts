import { persistKey, STORE_KEYS } from "@/lib/persist";
import { createToldOnce } from "@/lib/persist/told-once";

const failedRepositoriesTold = createToldOnce(
  persistKey(STORE_KEYS.failedRepositoriesTold),
  "traycer:failed-repositories-told",
);
export const useFailedRepositoriesToldStore = failedRepositoriesTold.store;

/** Runs `tell` in one window, the first time this person hears of the failure. */
export function tellFailedRepositoryOnce(
  viewerId: string,
  failureId: string,
  tell: () => void,
): void {
  failedRepositoriesTold.tellOnce(viewerId, failureId, tell);
}

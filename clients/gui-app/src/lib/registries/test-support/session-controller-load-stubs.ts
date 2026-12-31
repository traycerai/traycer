/**
 * What the epic session controller calls in other modules when its own module
 * loads: `createEpicSessionController` runs at import and subscribes to each.
 * Anything that imports the controller, as `history-navigation.ts` does, loads
 * it, so a suite that mocks one of these modules must still answer those
 * calls. It spreads the matching stubs into its factory, ahead of its own
 * fields:
 *
 * ```ts
 * vi.mock("@/lib/epics/epic-parking", async () => ({
 *   ...(await import("@/lib/registries/test-support/session-controller-load-stubs"))
 *     .EPIC_PARKING_LOAD_STUBS,
 *   useEpicParked: () => false,
 * }));
 * ```
 *
 * A call the controller adds at load is added here once, for every suite.
 */
function inertSubscribe(): () => void {
  return () => undefined;
}

export const EPIC_SESSION_REGISTRY_LOAD_STUBS = {
  getOpenEpicRegistry: () => ({ subscribe: inertSubscribe }),
  subscribeEpicOwnershipReleased: inertSubscribe,
};

export const EPIC_PARKING_LOAD_STUBS = {
  subscribeEpicParking: inertSubscribe,
};

export const DESKTOP_TABS_PERSISTENCE_LOAD_STUBS = {
  subscribeDesktopRestoredRoute: inertSubscribe,
};

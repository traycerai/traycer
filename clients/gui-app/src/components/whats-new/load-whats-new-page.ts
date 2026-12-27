/** The tour's page, which is not part of the app's first download. */
export const loadWhatsNewPage = () =>
  import("@/components/whats-new/whats-new-page");

/** The same with the setup in it, for the first launch on a device. */
export const loadFirstRun = () => import("@/components/whats-new/first-run");

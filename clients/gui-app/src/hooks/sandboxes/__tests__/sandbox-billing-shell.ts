import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";

/** What the next mounted billing runtime's shell answers as its App Store account. */
export const billingShell: { appStorefront: IAppStorefrontHost | null } = {
  appStorefront: null,
};

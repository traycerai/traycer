/**
 * Desktop IPC re-export of the shared auth result contracts. The canonical
 * definitions live in `@traycer-clients/shared/platform/runner-host`; this file
 * lets the Electron preload bridge import them from `src/ipc-contracts/` (per
 * the preload boundary rule) rather than reaching into the shared package,
 * mirroring how `host-management-types.ts` re-exports the host contract.
 */
export type {
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
export type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
export type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
export type { AuthTokenRefreshResult } from "@traycer-clients/shared/platform/runner-host";

export type {
  AccountCredentialDeletion,
  SignInSaveResult,
  CredentialsMigrationOutcome,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";

export type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
export type {
  A2aReviewRequestResult,
  A2aReviewRoute,
} from "@traycer-clients/shared/host-client/a2a-review-request";

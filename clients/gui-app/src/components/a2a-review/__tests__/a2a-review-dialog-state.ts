import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * What the dialog's mocked hooks read, apart from the fixture: a mock factory
 * cannot import the fixture, which imports the dialog the mocks are for.
 */

/** The host the dialog resolves for `hostId: null`. */
export const hostClient: { current: HostClient<HostRpcRegistry> | null } = {
  current: null,
};

/** An environment as the app's environment list reads it, to the fields the queue uses. */
export interface ListedEnvironment {
  environmentId: string;
  label: string;
  ownerKind: "organization" | "user";
  ownerId: string;
  kind: "team" | "personal";
  effectiveRole: "owner" | "admin" | "editor" | "viewer";
}

/** The person's own environments, as the app's environment list reads them. */
export const environments: { current: ListedEnvironment[] } = { current: [] };

/** Whether the environment list's last read failed (`isError`). */
export const environmentListFailed: { current: boolean } = { current: false };

/** Whether the window is narrow (`useIsNarrowWindow`): one pane at a time. */
export const narrow: { current: boolean } = { current: false };

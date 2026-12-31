import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";

/**
 * A host directory holding these computers. Where a computer's drafts are kept
 * follows from who owns it: a team's in the person's cloud, a person's on the
 * computer, and one with no owner (`null`) wherever this device last saved them.
 */
export function registerDraftComputers(
  computers: ReadonlyMap<string, HostOwnerPrincipal | null>,
): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => {
        const owner = computers.get(hostId);
        return owner === undefined
          ? null
          : { ...remoteEntry(hostId, null), owner };
      },
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

/** Registers computers the signed-in person owns. */
export function registerPersonalDraftComputers(
  userId: string,
  hostIds: readonly string[],
): void {
  registerDraftComputers(
    new Map(hostIds.map((hostId) => [hostId, { kind: "user", id: userId }])),
  );
}

export function forgetDraftComputers(): void {
  resetHostConnectionRegistryForTest();
}

/** The hooks that place a computer's drafts read who owns it through Query. */
export function draftQueryWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  // No collection timers: a suite on a fake clock counts the ones left.
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  return (props) =>
    createElement(QueryClientProvider, { client }, props.children);
}

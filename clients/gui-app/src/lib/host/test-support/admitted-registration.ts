import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteRegistration } from "@traycer-clients/shared/host-transport/remote/remote-registration";
import { registeredHost } from "./listed-computer-entries";

/** The live admission a listing keeps behind `entry`. */
export function admittedRegistration(
  entry: RemoteHostDirectoryEntry,
): RemoteRegistration {
  return {
    registry: "https://authn.invalid",
    authority: {
      userId: "user-1",
      signal: new AbortController().signal,
      canAccess: () => true,
    },
    admission: {
      kind: "present",
      row: {
        ...registeredHost,
        hostId: entry.hostId,
        publicKey: entry.publicKey,
        pqPublicKey: entry.pqPublicKey,
        registrationRevision: entry.registrationRevision,
      },
      observedAt: 0,
      access: () => true,
      status: () => "current",
    },
  };
}

/** What `HostDirectoryService.registrationOf(row)` answers over `listed`. */
export function registrationFor(
  row: HostDirectoryEntry,
  listed: RemoteRegistration | null,
): RemoteRegistration | null | undefined {
  if (
    !isRemoteHostDirectoryEntry(row) ||
    row.registrationRevision === undefined
  )
    return undefined;
  const live = listed?.admission.row;
  return live?.hostId === row.hostId &&
    live.registrationRevision === row.registrationRevision &&
    live.publicKey === row.publicKey &&
    (live.pqPublicKey ?? null) === row.pqPublicKey
    ? listed
    : null;
}

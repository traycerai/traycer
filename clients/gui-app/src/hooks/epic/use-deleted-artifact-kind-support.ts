import {
  useHostMethodSchemaVersion,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";

export interface DeletedArtifactKindSupport {
  /**
   * The host lists at `epic.deletedArtifacts.list@1.1`, so an entry's `kind`
   * is meaningful: present on every HTML, canvas and file entry, absent on a
   * markdown one. Below 1.1 no entry names a kind, whatever it is.
   */
  readonly namesKinds: boolean;
  readonly listMinor: number | null;
  /** The host serves `epic.deletedArtifacts.read` for an HTML or file entry. */
  readonly readsContent: boolean;
}

/** What a host's deleted-artifact list says about the kinds it holds. */
export function useDeletedArtifactKindSupport(
  hostId: string | null,
): DeletedArtifactKindSupport {
  const listVersion = useHostMethodSchemaVersion(
    hostId,
    "epic.deletedArtifacts.list",
  );
  const readsContent = useHostSupportsMethod(
    hostId,
    "epic.deletedArtifacts.read",
  );
  const listMinor = listVersion?.major === 1 ? listVersion.minor : null;
  return {
    namesKinds: listMinor !== null && listMinor >= 1,
    listMinor,
    readsContent,
  };
}

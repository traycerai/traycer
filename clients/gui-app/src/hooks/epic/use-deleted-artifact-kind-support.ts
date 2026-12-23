import {
  useHostMethodSchemaVersion,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";

export interface DeletedArtifactKindSupport {
  /**
   * List 1.1 and the 2.0 legacy arm name HTML, canvas and file kinds.
   * Below 1.1 the list does not distinguish those entries.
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
    namesKinds:
      listVersion?.major === 2 || (listMinor !== null && listMinor >= 1),
    listMinor,
    readsContent,
  };
}

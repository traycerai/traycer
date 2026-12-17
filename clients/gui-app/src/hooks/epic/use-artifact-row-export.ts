import {
  useEpicExportArtifacts,
  type EpicExportArtifactsInput,
} from "./use-epic-export-artifacts-mutation";
import { useIndexArtifactExport } from "./use-index-artifact-export";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";

/** Each row has one explicit index pick. The paused remedy uses its retained-copy export. */
export function useArtifactRowExport(epicId: string, artifactId: string) {
  const session = useArtifactIndexSession();
  const legacy = useEpicExportArtifacts();
  const indexed = useIndexArtifactExport(session);
  if (session === null) return legacy;
  return {
    isPending: indexed.isPending,
    mutate: ({
      format,
      archive,
      archiveTitle,
      includeNested,
    }: EpicExportArtifactsInput) => {
      indexed.start(
        {
          request: {
            epicId,
            selection: {
              kind: "selection",
              selection: { positions: [], include: [artifactId], exclude: [] },
              includeNested,
            },
          },
          format,
          archive,
          archiveTitle,
          minimumPlanned: 1,
        },
        undefined,
      );
    },
  };
}

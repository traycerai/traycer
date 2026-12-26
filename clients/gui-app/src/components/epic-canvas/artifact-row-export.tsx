import type { ReactNode } from "react";
import {
  useEpicExportArtifacts,
  type EpicExportArtifactsInput,
} from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { useIndexArtifactExport } from "@/hooks/epic/use-index-artifact-export";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";

export interface ArtifactRowExportAction {
  readonly isPending: boolean;
  readonly mutate: (input: EpicExportArtifactsInput) => void;
}

interface ArtifactRowExportProps {
  readonly epicId: string;
  readonly artifactId: string;
  readonly children: (action: ArtifactRowExportAction) => ReactNode;
}

/** The row owns the export so its pending state outlasts the menu. */
export function ArtifactRowExport(props: ArtifactRowExportProps) {
  const session = useArtifactIndexDisplaySession();
  return session === null ? (
    <LegacyArtifactRowExport>{props.children}</LegacyArtifactRowExport>
  ) : (
    <IndexedArtifactRowExport {...props} session={session} />
  );
}

function LegacyArtifactRowExport({
  children,
}: Pick<ArtifactRowExportProps, "children">) {
  return children(useEpicExportArtifacts());
}

function IndexedArtifactRowExport({
  children,
  epicId,
  artifactId,
  session,
}: ArtifactRowExportProps & { readonly session: ArtifactIndexSession }) {
  const active = useArtifactIndexSession() === session;
  const indexed = useIndexArtifactExport(session);
  return children({
    isPending: indexed.isPending,
    mutate: ({
      artifacts,
      format,
      archive,
      archiveTitle,
      includeNested,
    }: EpicExportArtifactsInput) => {
      if (!active || epicId !== session.epicId) return;
      if (!includeNested && !archive) {
        if (artifacts.length === 1 && artifacts[0].id === artifactId)
          indexed.startSingle(artifactId, format);
        return;
      }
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
  });
}

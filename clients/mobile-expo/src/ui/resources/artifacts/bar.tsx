import { supportsArtifactComments } from "@/lib/comments/artifact-comment-kind";
import { countOpenThreads } from "@/lib/comments/comment-filter-utils";
import { displayTitle } from "@/lib/display-title";
import { useStage, useNavigator } from "../../shell/navigator";
import { useBar, type BarButton, type MenuItem } from "../../shell/bar";
import { useThreads } from "../comments/threads";
import { openComments } from "../comments/open";
import { artifactMenu } from "./actions";
import { artifactsSlice } from "./live";
import type { ArtifactViewProps, Kind } from "./useArtifact";
import { useCanEdit } from "./writes";

/**
 * The bar over an open artifact: its name, its comments, and one menu with
 * what this kind can do above what every artifact can.
 */
export function useArtifactBar<K extends Kind>(
  { remote, task, artifact, records }: ArtifactViewProps<K>,
  {
    title,
    buttons,
    menu,
  }: {
    /** Names the part on show in place of the artifact. */
    readonly title: string | null;
    readonly buttons: readonly BarButton[];
    readonly menu: readonly MenuItem[];
  },
): void {
  const go = useNavigator();
  const { computer } = useStage();
  const canEdit = useCanEdit(computer, task.id);
  const threads = useThreads(task.id, artifact.id, records);
  const discussed = supportsArtifactComments(
    artifactsSlice(records).byId[artifact.id],
  );
  const { kind } = artifact;
  useBar({
    title: title ?? displayTitle(artifact.title, kind),
    right: [
      ...buttons,
      ...(!discussed
        ? []
        : [
            {
              label: "Comments",
              symbol: "text.bubble" as const,
              badge: countOpenThreads(threads),
              onPress: () =>
                openComments(go, task, { artifactId: artifact.id }),
            },
          ]),
      {
        label: "More",
        symbol: "ellipsis",
        menu: [
          ...(menu.length > 0
            ? [{ title: "", inline: true, children: menu }]
            : []),
          ...artifactMenu({
            go,
            remote,
            task,
            artifact,
            records,
            canEdit,
          }),
        ],
      },
    ],
  });
}

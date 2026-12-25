import {
  describeTreeDeleteDisclosure,
  selectionDescendantCounts,
} from "@/lib/epic-tree-cascade";
import { displayTitle } from "@/lib/display-title";
import type { Remote } from "../../../live/directory/rpc";
import type { MenuItem } from "../../shell/bar";
import type { Navigator, TaskRef } from "../../shell/navigator";
import { Confirm, Rename } from "../../task/sheets";
import type { Artifact, Records } from "../records";
import {
  EXPORT_FORMATS,
  exportArtifact,
  hasNestedMarkdown,
  isMarkdownRecord,
  type ExportFormat,
} from "./export";
import { treeSlice } from "./live";
import { canRestoreDeleted, deleteArtifact, renameArtifact } from "./writes";

const FORMAT_NAMES: Readonly<Record<ExportFormat, string>> = {
  markdown: "Markdown",
  pdf: "PDF",
};

/** What can be done to any artifact, in its row's menu and in its own bar. */
export function artifactMenu({
  go,
  remote,
  task,
  artifact,
  records,
  canEdit,
}: {
  readonly go: Pick<Navigator, "present">;
  readonly remote: Remote;
  readonly task: TaskRef;
  readonly artifact: Artifact;
  readonly records: Records;
  readonly canEdit: boolean;
}): readonly MenuItem[] {
  const name = displayTitle(artifact.title, artifact.kind);
  const exports: MenuItem[] = [];
  if (isMarkdownRecord(artifact)) {
    const add = (nested: boolean): void => {
      for (const format of EXPORT_FORMATS)
        exports.push({
          title: nested
            ? `With nested artifacts, ${FORMAT_NAMES[format]} ZIP`
            : FORMAT_NAMES[format],
          onPress: () =>
            void exportArtifact(
              remote,
              task.id,
              records,
              artifact,
              format,
              nested,
            ),
        });
    };
    add(false);
    if (hasNestedMarkdown(records, artifact.id)) add(true);
  }
  return [
    ...(exports.length === 0
      ? []
      : [
          {
            title: "Export",
            symbol: "square.and.arrow.up" as const,
            children: exports,
          },
        ]),
    {
      title: "Rename",
      symbol: "pencil",
      disabled: !canEdit,
      onPress: () =>
        go.present({
          title: "Rename artifact",
          bare: true,
          detents: "fit",
          render: () => (
            <Rename
              label="Rename artifact"
              value={artifact.title}
              save={(title) =>
                renameArtifact(remote, task.id, artifact.id, title)
              }
            />
          ),
        }),
    },
    {
      title: "Delete",
      symbol: "trash",
      destructive: true,
      disabled: !canEdit,
      onPress: () => {
        const { description, cascadeSummary, cascadeNestedUnder } =
          describeTreeDeleteDisclosure({
            kind: "artifact",
            selectedCount: 1,
            descendantsByKind: selectionDescendantCounts(treeSlice(records), [
              artifact.id,
            ]),
            restoreAvailable: canRestoreDeleted(remote),
          });
        go.present({
          title: "Delete artifact",
          bare: true,
          detents: "fit",
          render: () => (
            <Confirm
              title={`Delete “${name}”?`}
              body={
                cascadeSummary === null
                  ? description
                  : `${description} This will also delete ${cascadeSummary} nested under ${cascadeNestedUnder}.`
              }
              action="Delete"
              destructive
              refused={null}
              failure="Couldn’t delete artifact."
              run={() => deleteArtifact(remote, task.id, artifact.id)}
            />
          ),
        });
      },
    },
  ];
}

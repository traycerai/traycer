import { useMemo } from "react";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import { getBasename } from "@/lib/path/cross-platform-path";
import type { ChatSession, ComputerClient } from "../../../../client";
import type { DiffSource } from "../../../resources/diff/bundle-diffs";
import {
  DiffBundle,
  type DiffKind,
  FileHead,
  useDiffBundle,
} from "../../../resources/diff/DiffBundle";
import { parsePatch } from "../../../resources/diff/lines";
import { useDiffMenu } from "../../../resources/diff/useDiffMenu";
import { useBar } from "../../../shell/bar";
import { Counts } from "../../segments/work/FileChange";
import { readChange } from "./changes";

const PER_READ = 4;
const text = (): DiffKind => "text";
const nothing = () => null;

/** Every changed file's diff, one after another, as it was when it opened. */
export function ReviewChanges({
  computer,
  session,
  rows,
}: {
  computer: ComputerClient;
  session: ChatSession;
  rows: readonly AccumulatedChangeRow[];
}) {
  const source = useMemo<DiffSource<AccumulatedChangeRow>>(
    () => ({
      keyOf: (row) => row.filePath,
      pathOf: (row) => row.filePath,
      revisionOf: (row) => row.digest ?? "",
      pageSize: PER_READ,
      read: (files) =>
        Promise.all(
          files.map(async (row) => ({
            rows: parsePatch(await readChange(computer, session, row)),
            isBinary: false,
            truncatedAfter: null,
          })),
        ),
      readNewSide: null,
    }),
    [computer, session],
  );
  const bundle = useDiffBundle({ files: rows, source, kindOf: text });
  const view = useDiffMenu();
  useBar({
    title: "All changes",
    right: [
      {
        label: "Diff options",
        symbol: "ellipsis",
        menu: [...bundle.menu, { title: "", inline: true, children: view }],
      },
    ],
  });
  return (
    <DiffBundle
      bundle={bundle}
      header={null}
      head={(row, collapsed, found) => (
        <FileHead
          path={row.filePath}
          detail={row.filePath.slice(
            0,
            Math.max(
              0,
              row.filePath.length - getBasename(row.filePath).length - 1,
            ),
          )}
          label={row.filePath}
          collapsed={collapsed}
          found={found}
          menu={[]}
          trailing={
            <Counts
              additions={row.counts?.additions ?? 0}
              deletions={row.counts?.deletions ?? 0}
            />
          }
          onToggle={() => bundle.toggle(row)}
        />
      )}
      body={nothing}
      tapOf={nothing}
      onRefresh={bundle.restart}
    />
  );
}

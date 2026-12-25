import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import {
  NO_CHANGES,
  NO_FILE_CHANGES,
  NO_PREVIEW,
  type DiffHeadings,
} from "@/components/settings/skill-store/skill-dialog-words";
import type { ChangedSkillFile } from "@/components/settings/skill-store/skill-files";
import {
  movesOnly,
  shiftLine,
  type ComparedChange,
  type VersionChange,
} from "@/components/settings/skill-store/skill-version-change";
import { useSkillFileTextQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import type {
  SkillOwner,
  SkillPlace,
} from "@/lib/skill-store/skill-store-answers";
import { ownerEnvironmentName } from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import {
  DiffList,
  DiffRow,
  rowText,
  useDiffHighlight,
} from "../../resources/diff/DiffRows";
import {
  fillGaps,
  parsePatch,
  type DiffLine,
} from "../../resources/diff/lines";
import { useFind } from "../../resources/files/FindBar";
import { useCodeSize } from "../../resources/files/preferences";
import { Note, useGrouped } from "../../settings/controls";
import { SkillFile } from "./Files";
import { Badge, reachOf } from "./marks";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { ReadFailed, Spinner } from "./status";

/** Lines a page draws itself. A longer diff opens in a list of its own. */
const INLINE_LINES = 160;

interface Compared {
  readonly skillId: string;
  readonly owner: SkillOwner;
}

/**
 * What the later of two versions changes: what it does besides its files, then
 * each file that differs. `onDrawn` hears once the first of it is on screen.
 */
export function Comparison({
  skill,
  compared,
  headings,
  movedAs,
  readFailed,
  entryFile,
  onDrawn,
}: {
  skill: Compared;
  compared: ComparedChange;
  headings: DiffHeadings;
  movedAs: "sentence" | "chips" | null;
  readFailed: string;
  /** Offers `SKILL.md` with every version, changed or not. */
  entryFile: boolean;
  onDrawn: (() => void) | null;
}) {
  if (compared.kind === "failed")
    return <ReadFailed message={readFailed} retry={compared.retry} />;
  if (compared.kind === "reading")
    return <Spinner label="Loading the change" />;
  return (
    <ReadComparison
      skill={skill}
      change={compared.change}
      headings={headings}
      movedAs={movedAs}
      readFailed={readFailed}
      entryFile={entryFile}
      onDrawn={onDrawn}
    />
  );
}

function useReportDrawn(onDrawn: (() => void) | null, drawn: boolean) {
  const report = useEffectEvent(() => onDrawn?.());
  useEffect(() => {
    if (drawn) report();
  }, [drawn]);
}

/** `SKILL.md`, changed or not, then the other files the version changed. */
function withEntryFile(change: VersionChange): readonly ChangedSkillFile[] {
  return change.entryFile === null
    ? change.files
    : [
        change.entryFile,
        ...change.files.filter((file) => file.path !== SKILL_ENTRY_FILE),
      ];
}

function ReadComparison({
  skill,
  change,
  headings,
  movedAs,
  readFailed,
  entryFile,
  onDrawn,
}: {
  skill: Compared;
  change: VersionChange;
  headings: DiffHeadings;
  movedAs: "sentence" | "chips" | null;
  readFailed: string;
  entryFile: boolean;
  onDrawn: (() => void) | null;
}) {
  const files = entryFile ? withEntryFile(change) : change.files;
  const [first] = change.files;
  useReportDrawn(onDrawn, first === undefined);
  return (
    <View style={styles.stack}>
      {movedAs !== null && (
        <BesidesFiles change={change} movedAs={movedAs} owner={skill.owner} />
      )}
      {files.map((file) => (
        <ComparedFile
          key={file.path}
          skillId={skill.skillId}
          file={file}
          headings={headings}
          readFailed={readFailed}
          opened={file === first || file.path === first?.path}
          onDrawn={file.path === first?.path ? onDrawn : null}
        />
      ))}
    </View>
  );
}

function BesidesFiles({
  change,
  movedAs,
  owner,
}: {
  change: VersionChange;
  movedAs: "sentence" | "chips";
  owner: SkillOwner;
}) {
  const chips = movedAs === "chips" ? change.moved : null;
  const shift = shiftLine(
    chips === null ? change : { ...change, moved: null },
    ownerEnvironmentName(owner),
  );
  return (
    <>
      {chips !== null && (
        <Moved from={chips.from} to={chips.to} owner={owner} />
      )}
      {shift !== null && <Note>{shift}</Note>}
      {change.files.length === 0 && shift === null && chips === null && (
        <Note>{NO_CHANGES}</Note>
      )}
      {movesOnly(change) && <Note>{NO_FILE_CHANGES}</Note>}
    </>
  );
}

/** Where a skill applied, then where it applies. */
export function Moved({
  from,
  to,
  owner,
}: {
  from: readonly SkillPlace[];
  to: readonly SkillPlace[];
  owner: SkillOwner;
}) {
  const { colors } = useAppearance();
  const before = reachOf(from, owner);
  const after = reachOf(to, owner);
  return (
    <View style={styles.moved}>
      {before !== null && <Badge label={before} tone="muted" />}
      {before !== null && after !== null && (
        <Symbol name="arrow.right" size={12} color={colors.muted} />
      )}
      {after !== null && <Badge label={after} tone="text" />}
    </View>
  );
}

function fileStatus({ before, after }: ChangedSkillFile): string | null {
  if (before?.sha256 === after?.sha256) return null;
  if (before === null) return "Added";
  return after === null ? "Deleted" : "Changed";
}

function ComparedFile({
  skillId,
  file,
  headings,
  readFailed,
  opened,
  onDrawn,
}: {
  skillId: string;
  file: ChangedSkillFile;
  headings: DiffHeadings;
  readFailed: string;
  opened: boolean;
  onDrawn: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const { card } = useGrouped();
  const pages = useSkillPages();
  const [open, setOpen] = useState(opened);
  const status = fileStatus(file);
  const { after } = file;
  const unchanged = status === null && after !== null ? after : null;
  return (
    <View style={[styles.file, { backgroundColor: card }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={unchanged ? undefined : { expanded: open }}
        onPress={() =>
          unchanged
            ? pages.push(
                file.path,
                <SkillFile
                  source={{
                    kind: "store",
                    skillId,
                    version: unchanged.version,
                  }}
                  file={{ path: file.path, sha256: unchanged.sha256 }}
                />,
              )
            : setOpen(!open)
        }
        style={({ pressed }) => [
          styles.head,
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <Symbol name="doc.text" size={16} color={colors.muted} />
        <AppText kind="subhead" weight="500" style={styles.path}>
          {file.path}
        </AppText>
        <AppText kind="footnote" tone="muted">
          {status ?? "Unchanged"}
        </AppText>
        <Symbol
          name={
            unchanged ? "chevron.right" : open ? "chevron.up" : "chevron.down"
          }
          size={12}
          color={colors.muted}
        />
      </Pressable>
      {open && !unchanged && (
        <FileDiff
          skillId={skillId}
          file={file}
          headings={headings}
          readFailed={readFailed}
          onDrawn={onDrawn}
        />
      )}
    </View>
  );
}

/** A file's two sides. A side it does not exist on is empty. */
function FileDiff({
  skillId,
  file,
  headings,
  readFailed,
  onDrawn,
}: {
  skillId: string;
  file: ChangedSkillFile;
  headings: DiffHeadings;
  readFailed: string;
  onDrawn: (() => void) | null;
}) {
  const { environmentId } = useSkillEnvironment();
  const before = useSkillFileTextQuery(environmentId, skillId, file.before);
  const after = useSkillFileTextQuery(environmentId, skillId, file.after);
  const beforeText = file.before === null ? "" : before.data;
  const afterText = file.after === null ? "" : after.data;
  const noPreview = beforeText === null || afterText === null;
  useReportDrawn(onDrawn, noPreview);
  if (before.isError || after.isError)
    return (
      <ReadFailed
        message={readFailed}
        retry={() => {
          if (before.isError) void before.refetch();
          if (after.isError) void after.refetch();
        }}
      />
    );
  if (beforeText === undefined || afterText === undefined)
    return <Spinner label="Loading the file" />;
  if (beforeText === null || afterText === null)
    return (
      <View style={styles.note}>
        <Note>{NO_PREVIEW}</Note>
      </View>
    );
  return (
    <TextDiff
      path={file.path}
      before={beforeText}
      after={afterText}
      headings={headings}
      onDrawn={onDrawn}
    />
  );
}

function TextDiff({
  path,
  before,
  after,
  headings,
  onDrawn,
}: {
  path: string;
  before: string;
  after: string;
  headings: DiffHeadings;
  onDrawn: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const pages = useSkillPages();
  const size = useCodeSize();
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const hunks = useMemo(
    () =>
      parsePatch(
        buildSnapshotUnifiedPatch({
          filePath: path,
          beforeContent: before,
          afterContent: after,
          ignoreWhitespace: false,
        }),
      ),
    [path, before, after],
  );
  const rows = useMemo(
    () => fillGaps(hunks, after === "" ? null : after.split("\n"), opened),
    [hunks, after, opened],
  );
  const spans = useDiffHighlight(rows, path);
  useReportDrawn(onDrawn, true);
  return (
    <View>
      <View style={styles.legend}>
        <AppText kind="caption" style={{ color: colors.danger }}>
          − {headings.before}
        </AppText>
        <AppText kind="caption" tone="success">
          + {headings.after}
        </AppText>
      </View>
      {rows.slice(0, INLINE_LINES).map((row, index) => (
        <DiffRow
          key={index}
          row={row}
          spans={spans?.[index]}
          gutter={0}
          size={size}
          wrap
          numbers={false}
          matches={undefined}
          current={null}
          onOpenGap={(gap) => setOpened(new Set([...opened, gap.after]))}
          onLine={null}
        />
      ))}
      {rows.length > INLINE_LINES && (
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            pages.push(path, <WholeDiff rows={hunks} path={path} />)
          }
          style={styles.more}
        >
          <AppText kind="subhead" tone="accent">
            Show all {rows.length.toLocaleString()} lines
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

function WholeDiff({
  rows,
  path,
}: {
  rows: readonly DiffLine[];
  path: string;
}) {
  const find = useFind(useMemo(() => rows.map(rowText), [rows]));
  return (
    <DiffList
      rows={rows}
      path={path}
      find={find}
      header={null}
      onOpenGap={null}
      onLine={null}
      onRefresh={null}
    />
  );
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  moved: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  file: { borderRadius: 22, borderCurve: "continuous", overflow: "hidden" },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  path: { flex: 1 },
  legend: {
    flexDirection: "row",
    gap: 14,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  note: { paddingBottom: 16 },
  more: { minHeight: 48, alignItems: "center", justifyContent: "center" },
});

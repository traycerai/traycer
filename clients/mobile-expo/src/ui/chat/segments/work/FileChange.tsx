import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { FILE_EDIT_REASON_COPY } from "@/lib/chat/file-edit-reason-copy";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import type { FileChangeSegment } from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { request } from "../../../create/creation";
import { AppText } from "../../../parts";
import { highlightDiff } from "../../../resources/diff/DiffRows";
import {
  type DiffLine,
  isHunk,
  parsePatch,
} from "../../../resources/diff/lines";
import { PatchScreen } from "../../../resources/diff/PatchScreen";
import { useNavigator } from "../../../shell/navigator";
import { type Span, syntaxColor } from "../../markdown/highlight";
import { useTranscript } from "../context";
import { Line, More, Note, styles as shared, type State } from "./parts";
import { publishedDiff } from "./published";
import { ReadCache, useRead } from "./reads";
import { endedState } from "./state";
import { useOpen } from "./store";

interface FileDiff {
  readonly patch: string;
  readonly lines: readonly DiffLine[];
  /** Why there is nothing to show, when there are no lines. */
  readonly note: string | null;
  /** What to say when the diff was made from the first part of a file. */
  readonly partial: string | null;
  readonly settled: boolean;
}

const diffs = new ReadCache<FileDiff>({
  limit: 3_000_000,
  weigh: (diff) => diff.patch.length * 2 + 100,
  fresh: (diff) => (diff.settled ? null : 30_000),
});

export function changeVerb(operation: string): string {
  switch (operation) {
    case "delete":
      return "Delete";
    case "create":
      return "Create";
    case "ambiguous":
      return "Write";
    default:
      return "Edit";
  }
}

function changeState(segment: FileChangeSegment): State {
  if (segment.isStreaming) return "running";
  if (segment.reason === "capture_failed") return "failed";
  return endedState(segment.endState, false);
}

export function Counts({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions === 0 && deletions === 0) return null;
  return (
    <View style={styles.counts}>
      {additions > 0 ? (
        <AppText kind="footnote" tone="success" style={shared.figures}>
          {`+${additions}`}
        </AppText>
      ) : null}
      {deletions > 0 ? (
        <AppText kind="footnote" tone="error" style={shared.figures}>
          {`−${deletions}`}
        </AppText>
      ) : null}
    </View>
  );
}

/** One file the agent changed. The diff is read when the row opens. */
export const FileStep = memo(function FileStep({
  segment,
}: {
  segment: FileChangeSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const changed = segment.additions > 0 || segment.deletions > 0;
  return (
    <Line
      symbol="pencil"
      title={changeVerb(segment.operation)}
      detail={segment.filePath}
      code
      cutFrom="start"
      state={changeState(segment)}
      figures={
        segment.reason === "denied" ? (
          <AppText kind="footnote" tone="muted">
            Denied
          </AppText>
        ) : (
          <Counts additions={segment.additions} deletions={segment.deletions} />
        )
      }
      open={open}
      onPress={toggle}
    >
      {changed ? (
        <InlineDiff
          path={segment.filePath}
          beforeHash={segment.beforeHash}
          afterHash={segment.afterHash}
        />
      ) : (
        <Note>{FILE_EDIT_REASON_COPY[segment.reason]}</Note>
      )}
    </Line>
  );
});

const INLINE_LINES = 30;

export function InlineDiff({
  path,
  beforeHash,
  afterHash,
}: {
  path: string;
  beforeHash: string | null;
  afterHash: string | null;
}) {
  const navigator = useNavigator();
  const { computer, openFile, published } = useTranscript();
  const [state, retry] = useRead(
    diffs,
    `${published === null ? "" : published.chatId}:${beforeHash}:${afterHash}:${path}`,
    async () => {
      if (beforeHash === null && afterHash === null)
        return missing(FILE_EDIT_REASON_COPY.blob_missing, true);
      if (computer.remote === null) throw new Error("Not connected");
      const { reason, beforeContent, afterContent, partial } =
        published === null
          ? {
              ...(await request(computer.remote, "snapshots.readSnapshotDiff", {
                beforeHash,
                afterHash,
              })),
              partial: null,
            }
          : await publishedDiff(computer, published, { beforeHash, afterHash });
      if (reason !== "snapshot")
        return missing(FILE_EDIT_REASON_COPY[reason], false);
      const patch = buildSnapshotUnifiedPatch({
        filePath: path,
        beforeContent,
        afterContent,
        ignoreWhitespace: false,
      });
      return {
        patch,
        lines: parsePatch(patch),
        note: null,
        partial,
        settled: true,
      };
    },
  );
  if (state.status === "loading") return <Note>Loading diff…</Note>;
  if (state.status === "failed")
    return (
      <View style={styles.failed}>
        <Note>Couldn’t load this diff.</Note>
        <More label="Retry" onPress={retry} />
      </View>
    );
  const { lines, note, partial, patch } = state.value;
  if (note !== null) return <Note>{note}</Note>;
  return (
    <View style={shared.block}>
      <DiffPreview path={path} lines={lines} />
      {partial === null ? null : <Note>{partial}</Note>}
      <View style={styles.doors}>
        {lines.length > INLINE_LINES ? (
          <More
            label="Show the whole diff"
            onPress={() =>
              navigator.pushRoot({
                title: nameOf(path),
                render: () => (
                  <PatchScreen
                    path={path}
                    load={() => Promise.resolve({ patch, truncated: false })}
                  />
                ),
              })
            }
          />
        ) : null}
        <More label="Open file" onPress={() => openFile(path, null)} />
      </View>
    </View>
  );
}

function missing(note: string, settled: boolean): FileDiff {
  return { patch: "", lines: [], note, partial: null, settled };
}

export function nameOf(path: string): string {
  return path.split("/").at(-1) ?? path;
}

function DiffPreview({
  path,
  lines,
}: {
  path: string;
  lines: readonly DiffLine[];
}) {
  const { colors } = useAppearance();
  const shown = useMemo(() => lines.slice(0, INLINE_LINES), [lines]);
  const [spans, setSpans] = useState<
    readonly (readonly Span[] | undefined)[] | null
  >(null);
  useEffect(() => highlightDiff(shown, path, setSpans), [path, shown]);
  return (
    <View style={[styles.diff, { backgroundColor: colors.surface }]}>
      {shown.map((line, index) => (
        <DiffRow key={index} line={line} spans={spans?.[index]} />
      ))}
    </View>
  );
}

const LINE_CHARACTERS = 400;

const DiffRow = memo(function DiffRow({
  line,
  spans,
}: {
  line: DiffLine;
  spans: readonly Span[] | undefined;
}) {
  const { colors, dark } = useAppearance();
  if (isHunk(line) || line.kind === "note")
    return (
      <Text
        numberOfLines={1}
        style={[shared.code, styles.hunk, { color: colors.muted }]}
      >
        {isHunk(line)
          ? `${line.hidden} unmodified ${line.hidden === 1 ? "line" : "lines"}`
          : line.text}
      </Text>
    );
  const tint =
    line.kind === "add"
      ? colors.success
      : line.kind === "delete"
        ? colors.error
        : null;
  return (
    <View
      style={[styles.row, tint !== null && { backgroundColor: `${tint}1f` }]}
    >
      <Text style={[shared.code, styles.number, { color: colors.muted }]}>
        {line.after ?? line.before}
      </Text>
      <Text style={[shared.code, styles.sign, { color: tint ?? colors.muted }]}>
        {line.kind === "add" ? "+" : line.kind === "delete" ? "−" : " "}
      </Text>
      <Text
        selectable
        style={[shared.code, styles.text, { color: colors.text }]}
      >
        {spans === undefined || line.text.length > LINE_CHARACTERS
          ? line.text.slice(0, LINE_CHARACTERS)
          : spans.map((span, index) => (
              <Text
                key={index}
                style={{ color: syntaxColor(span.scope, dark) ?? colors.text }}
              >
                {span.text}
              </Text>
            ))}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  counts: { flexDirection: "row", gap: 5 },
  failed: { flexDirection: "row", alignItems: "center", gap: 10 },
  doors: { flexDirection: "row", gap: 18 },
  diff: {
    borderRadius: 10,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingVertical: 6,
  },
  row: { flexDirection: "row", paddingRight: 10 },
  hunk: { paddingHorizontal: 10, paddingVertical: 3 },
  number: {
    minWidth: 36,
    paddingRight: 4,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  sign: { width: 14, textAlign: "center" },
  text: { flex: 1 },
});

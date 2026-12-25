import { memo, useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import {
  distinctArtifactCount,
  groupArtifactFolderChanges,
} from "@/lib/chat/artifact-folder-bundles";
import type {
  ArtifactChangeEntry,
  ArtifactChangeRow,
  MessageSegment,
} from "@/stores/composer/chat-store";
import {
  isNoOpCheckpointEntry,
  type TurnCheckpointManifest,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import { useAppearance } from "../../../appearance";
import { AppText, haptic, PrimaryButton, toast } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import {
  useCarryTranscript,
  useTranscript,
  useTranscriptState,
} from "../context";
import { changeVerb, Counts, FileStep, InlineDiff, nameOf } from "./FileChange";
import { Line, More, Note, Rail } from "./parts";
import { useSession } from "./session";
import { useOpen } from "./store";

type ChangesSegment = Extract<MessageSegment, { kind: "file_change_group" }>;

const PAGE = 40;

/** Everything a turn changed, with one way back. */
export const Changes = memo(function Changes({
  segment,
}: {
  segment: ChangesSegment;
}) {
  const [open, toggle] = useOpen(segment.id);
  const [shown, setShown] = useState(PAGE);
  const { holdPlace } = useTranscript();
  const { artifacts, checkpointManifest, files } = segment;
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  const hidden = files.length - shown;
  return (
    <View>
      <Line
        symbol="plus.forwardslash.minus"
        title="Changes"
        detail={countWords(files.length, artifacts.length)}
        figures={<Counts additions={additions} deletions={deletions} />}
        open={open}
        onPress={toggle}
      >
        <Rail>
          {files.slice(0, shown).map((file) => (
            <FileStep key={file.id} segment={file} />
          ))}
          {hidden > 0 ? (
            <More
              label={`Show ${Math.min(PAGE, hidden)} more of ${hidden}`}
              onPress={() => {
                holdPlace();
                setShown(shown + PAGE);
              }}
            />
          ) : null}
          {artifacts.map((entry) => (
            <ArtifactLine key={artifactKey(entry)} entry={entry} />
          ))}
        </Rail>
      </Line>
      {checkpointManifest === null ? null : (
        <Undo segment={segment} manifest={checkpointManifest} />
      )}
    </View>
  );
});

function countWords(files: number, artifacts: number): string {
  return [
    files > 0 ? `${files} file${files > 1 ? "s" : ""}` : null,
    artifacts > 0 ? `${artifacts} artifact${artifacts > 1 ? "s" : ""}` : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

function artifactKey(entry: ArtifactChangeEntry): string {
  return entry.kind === "single"
    ? `artifact:${entry.item.artifactId ?? entry.item.filePath}`
    : `artifact:${entry.artifactId}`;
}

function ArtifactLine({ entry }: { entry: ArtifactChangeEntry }) {
  const [open, toggle] = useOpen(artifactKey(entry));
  const { openArtifact } = useTranscript();
  const single = entry.kind === "single" ? entry.item : null;
  const title =
    (single?.title ?? (entry.kind === "bundle" ? entry.title : null)) ||
    "Untitled artifact";
  const id = entry.kind === "bundle" ? entry.artifactId : single?.artifactId;
  const operation =
    entry.kind === "bundle" ? entry.operation : (single?.operation ?? "edit");
  const files: readonly ArtifactChangeRow[] =
    entry.kind === "bundle"
      ? entry.members.map((member) => member.item)
      : [entry.item];
  return (
    <Line
      symbol="doc.richtext"
      title={changeVerb(operation)}
      detail={title}
      open={open}
      onPress={toggle}
    >
      {files.map((file) => (
        <View key={file.filePath} style={styles.part}>
          {files.length > 1 ? <Note>{nameOf(file.filePath)}</Note> : null}
          <InlineDiff
            path={file.filePath}
            beforeHash={file.beforeHash}
            afterHash={file.afterHash}
          />
        </View>
      ))}
      {id && operation !== "delete" ? (
        <More label="Open artifact" onPress={() => openArtifact(id)} />
      ) : null}
    </Line>
  );
}

function useUndo(manifest: TurnCheckpointManifest) {
  const { computer } = useTranscript();
  const { canAct, working } = useTranscriptState();
  const role = useSession((state) => state.access?.role ?? null);
  const slot = useSession((state) => state.restore);
  const sending = useSession((state) =>
    Object.values(state.pendingActions).some(
      ({ action }) =>
        action === "restoreCheckpoint" ||
        action === "revertFileChanges" ||
        action === "editUserMessage",
    ),
  );
  const entries = manifest.entries.filter(
    (entry) => !isNoOpCheckpointEntry(entry),
  );
  const undoable = entries.filter((entry) => entry.undoable);
  const mine = slot?.checkpointId === manifest.checkpointId ? slot : null;
  const progress =
    mine?.kind === "progressing"
      ? `Restored ${mine.processedCount} of ${mine.totalCount}`
      : null;
  const blocked =
    role === null
      ? "Restore unavailable."
      : role !== "owner"
        ? "Only the agent owner can restore files."
        : computer.remote?.hostId !== manifest.capturingHostId
          ? "Undo unavailable on this device."
          : working
            ? "Wait for the active turn to finish or stop it before restoring."
            : undoable.length === 0
              ? "Nothing to restore."
              : canAct
                ? null
                : "Restore unavailable.";
  return {
    entries,
    undoable,
    blocked,
    progress,
    busy:
      sending === true ||
      mine?.kind === "in-flight" ||
      mine?.kind === "progressing",
  };
}

function Undo({
  segment,
  manifest,
}: {
  segment: ChangesSegment;
  manifest: TurnCheckpointManifest;
}) {
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const { blocked, busy, entries, progress } = useUndo(manifest);
  if (entries.length === 0) return null;
  if (busy)
    return (
      <View style={styles.undo}>
        <Note>{progress ?? "Restore in progress."}</Note>
      </View>
    );
  return (
    <View style={styles.undo}>
      <More
        label="Undo"
        onPress={() => {
          if (blocked !== null) {
            haptic("warning");
            toast({ message: blocked });
            return;
          }
          navigator.present({
            title: "Undo this turn?",
            detents: "half",
            render: () =>
              carry(<UndoSheet segment={segment} manifest={manifest} />),
          });
        }}
      />
    </View>
  );
}

function UndoSheet({
  segment,
  manifest,
}: {
  segment: ChangesSegment;
  manifest: TurnCheckpointManifest;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const { thread } = useTranscript();
  const { blocked, busy, entries, progress, undoable } = useUndo(manifest);
  const [withArtifacts, setWithArtifacts] = useState(true);
  const artifacts = distinctArtifactCount(undoable);
  const skipped = entries.length - undoable.length;
  const rows = groupArtifactFolderChanges(
    entries,
    (entry) => entry.artifact ?? null,
  );
  const restore = async () => {
    const live = thread();
    const action = live?.session.store
      .getState()
      .restoreCheckpoint(manifest.checkpointId, withArtifacts);
    if (!live || !action) {
      haptic("error");
      toast({ message: "Restore unavailable." });
      return;
    }
    const refusal = await live.settled(action);
    if (refusal !== null) {
      haptic("error");
      toast({ message: refusal.reason });
      return;
    }
    haptic("success");
    navigator.back();
  };
  return (
    <View style={styles.sheet}>
      <AppText kind="subhead" tone="muted">
        {summaryOf(undoable.length, skipped)}
      </AppText>
      <View style={[styles.list, { backgroundColor: colors.surface }]}>
        {rows.slice(0, PAGE).map((row) => {
          const bundle = row.kind === "bundle";
          const undone = bundle || row.item.undoable;
          return (
            <AppText
              key={bundle ? row.artifactId : row.item.filePath}
              kind="footnote"
              tone={undone ? "text" : "muted"}
              numberOfLines={1}
              ellipsizeMode="head"
            >
              {bundle
                ? (row.title ?? "Untitled artifact")
                : (row.item.artifact?.title ?? row.item.filePath)}
              {undone ? "" : " · cannot be undone"}
            </AppText>
          );
        })}
        {rows.length > PAGE ? (
          <Note>{`${rows.length - PAGE} more`}</Note>
        ) : null}
      </View>
      {segment.hasLaterOverlappingChanges ? (
        <Note>
          Files modified again in later turns will be reverted to their state at
          the start of this turn.
        </Note>
      ) : null}
      {artifacts > 0 ? (
        <View style={styles.choice}>
          <AppText kind="body" style={styles.words}>
            {artifacts === 1
              ? "Also revert 1 artifact"
              : `Also revert ${artifacts} artifacts`}
          </AppText>
          <Switch
            value={withArtifacts}
            onValueChange={setWithArtifacts}
            disabled={busy}
          />
        </View>
      ) : null}
      {progress === null ? null : <Note>{progress}</Note>}
      <PrimaryButton
        kind="destructive"
        label="Restore"
        busy={busy}
        disabled={blocked !== null}
        onPress={() => void restore()}
      />
      {blocked === null ? null : <Note>{blocked}</Note>}
    </View>
  );
}

function summaryOf(undoable: number, skipped: number): string {
  const files = (count: number) => (count === 1 ? "file" : "files");
  if (undoable === 0)
    return `Nothing to restore - ${skipped} ${files(skipped)} cannot be undone.`;
  if (skipped === 0)
    return `Restoring ${undoable} ${files(undoable)} to the state at the start of this turn.`;
  return `Restoring ${undoable} of ${undoable + skipped} files. ${skipped} cannot be undone.`;
}

const styles = StyleSheet.create({
  part: { gap: 4 },
  undo: { paddingLeft: 25, paddingBottom: 6 },
  sheet: { padding: 16, gap: 14 },
  list: {
    borderRadius: 12,
    borderCurve: "continuous",
    padding: 12,
    gap: 8,
  },
  choice: { flexDirection: "row", alignItems: "center", gap: 12 },
  words: { flex: 1 },
});

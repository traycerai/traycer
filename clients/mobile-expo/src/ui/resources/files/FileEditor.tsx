import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import type {
  FileEditIdentity,
  FileEditRuntime,
  FileEditRuntimeState,
} from "@/lib/workspace/file-edit-runtime";
import { getBasename } from "@/lib/path/cross-platform-path";
import {
  useEffect,
  useEffectEvent,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { call } from "../../../live/directory/rpc";
import { common, useAppearance } from "../../appearance";
import { AppText, Chip, SkeletonRows, toast } from "../../parts";
import { useBar } from "../../shell/bar";
import { useScreenActive } from "../../shell/stack";
import type { Live } from "../read";
import { edits } from "./drafts";
import { MONO } from "./CodeView";
import { useCodeSize } from "./preferences";
import { copyText } from "./share";
import { plainTyping } from "./typing";

const KEPT = "Your changes are kept on this phone.";
/** Shorter saves show nothing, so typing does not make the line flicker. */
const SAVING_DELAY_MS = 300;

function unsaved({ status }: FileEditRuntimeState): boolean {
  return status === "offline" || status === "error" || status === "conflict";
}

/** Edits one file in place. Changes save as the person types. */
export function FileEditor({
  remote,
  identity,
  disk,
  caret,
  readDisk,
  onDone,
}: {
  remote: Live;
  identity: FileEditIdentity;
  /** The file as it was read. */
  disk: string;
  /** Where typing starts. Null waits for a tap. */
  caret: number | null;
  /** Reads the whole file again. Rejects when it can't. */
  readDisk: () => Promise<string>;
  onDone: (saved: string) => void;
}) {
  const surface = useId();
  const [runtime, setRuntime] = useState<FileEditRuntime | null>(null);
  const start = useEffectEvent(async (current: () => boolean) => {
    const revision = await fileContentRevision(disk);
    if (!current()) return null;
    return edits.attach({
      identity,
      initialDisk: { content: disk, revision },
      surfaceId: surface,
      writer: (request) => call(remote, "workspace.writeFile", request, null),
    });
  });
  useEffect(() => {
    let open = true;
    let detach: (() => void) | null = null;
    void start(() => open).then(async (attached) => {
      if (attached === null) return;
      const { runtime: opened } = attached;
      detach = () => {
        const saving = opened.flush();
        attached.detach();
        void saving.then(() => {
          if (unsaved(opened.store.getState()))
            toast({
              message: `Couldn’t save ${getBasename(opened.store.getState().identity.filePath)}. ${KEPT}`,
              tone: "error",
            });
        });
      };
      if (!open) return detach();
      await opened.whenRecovered();
      if (!open) return;
      opened.claimOwnership(surface);
      setRuntime(opened);
    });
    return () => {
      open = false;
      detach?.();
    };
  }, [surface]);

  return runtime === null ? (
    <Opening name={getBasename(identity.filePath)} />
  ) : (
    <Editing
      runtime={runtime}
      surface={surface}
      caret={caret}
      readDisk={readDisk}
      onDone={onDone}
    />
  );
}

function Opening({ name }: { name: string }) {
  useBar({ title: name });
  return <SkeletonRows count={12} />;
}

function Editing({
  runtime,
  surface,
  caret,
  readDisk,
  onDone,
}: {
  runtime: FileEditRuntime;
  surface: string;
  caret: number | null;
  readDisk: () => Promise<string>;
  onDone: (saved: string) => void;
}) {
  const { colors } = useAppearance();
  const size = useCodeSize();
  const keyboard = useKeyboardState((shown) => shown.height);
  const { store } = runtime;
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [closing, setClosing] = useState(false);
  // Held until the field reports it, then the caret is the person's.
  const [placed, setPlaced] = useState(caret);
  const start =
    placed === null ? null : Math.min(placed, state.draftContent.length);
  const active = useScreenActive();
  useEffect(() => {
    if (!active) void runtime.flush();
  }, [active, runtime]);

  async function done() {
    setClosing(true);
    await runtime.flush();
    setClosing(false);
    const { draftContent, isDirty } = store.getState();
    if (!isDirty) onDone(draftContent);
  }
  useBar({
    title: getBasename(state.identity.filePath),
    right: [
      {
        label: "Done",
        prominent: true,
        disabled: closing,
        onPress: () => void done(),
      },
    ],
  });

  async function settle(keep: "mine" | "disk") {
    try {
      const content = state.conflict?.diskContent ?? (await readDisk());
      const latest = { content, revision: await fileContentRevision(content) };
      if (keep === "mine") await runtime.resolveKeepMine(latest);
      else runtime.resolveUseDisk(latest);
    } catch (error) {
      runtime.setConflictResolutionError(
        error instanceof Error
          ? error.message
          : `Couldn’t load the latest file from disk. ${KEPT}`,
      );
    }
  }

  return (
    <View style={common.fill}>
      <Status
        state={state}
        retry={() => void runtime.retry()}
        settle={(keep) => void settle(keep)}
      />
      <TextInput
        accessibilityLabel={`Contents of ${getBasename(state.identity.filePath)}`}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus={caret !== null}
        editable={state.ownerSurfaceId === surface}
        multiline
        smartInsertDelete={false}
        spellCheck={false}
        value={state.draftContent}
        selection={start === null ? undefined : { start, end: start }}
        onSelectionChange={({ nativeEvent }) => {
          if (nativeEvent.selection.start === start) setPlaced(null);
        }}
        onChangeText={(text) => {
          setPlaced(null);
          runtime.setDraft(surface, plainTyping(state.draftContent, text));
        }}
        style={[
          styles.text,
          {
            color: colors.text,
            fontSize: size,
            lineHeight: Math.round(size * 1.5),
          },
        ]}
      />
      <View style={{ height: keyboard }} />
    </View>
  );
}

function useSaving({ status }: FileEditRuntimeState): boolean {
  const busy = status === "dirty" || status === "saving";
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setLong(true), SAVING_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [busy]);
  return busy && long;
}

/** Whether the changes reached the computer, and what to do when they didn't. */
function Status({
  state,
  retry,
  settle,
}: {
  state: FileEditRuntimeState;
  retry: () => void;
  settle: (keep: "mine" | "disk") => void;
}) {
  const { colors } = useAppearance();
  const saving = useSaving(state);
  if (state.status === "conflict")
    return (
      <View style={[styles.status, { borderColor: colors.border }]}>
        <AppText kind="footnote" tone="notice">
          {state.conflict?.error ?? "This file changed on disk"}
        </AppText>
        <View style={styles.actions}>
          <Chip
            label="Copy mine"
            onPress={() => void copyText(state.draftContent, "Copied")}
          />
          <Chip label="Use disk" onPress={() => settle("disk")} />
          <Chip label="Keep mine" selected onPress={() => settle("mine")} />
        </View>
      </View>
    );
  if (state.status === "offline" || state.status === "error")
    return (
      <View style={[styles.status, { borderColor: colors.border }]}>
        <AppText kind="footnote" tone="error">
          {state.error ?? "Autosave failed"}
        </AppText>
        <View style={styles.actions}>
          <AppText kind="footnote" tone="muted" style={common.fill}>
            {KEPT}
          </AppText>
          <Chip label="Retry" onPress={retry} />
        </View>
      </View>
    );
  const text = saving
    ? "Saving changes…"
    : state.recoveryStatus === "unavailable"
      ? "This phone can’t keep unsaved changes."
      : state.lastSavedAt === null
        ? "Changes save as you type."
        : "All changes saved";
  return (
    <AppText kind="caption" tone="muted" style={styles.quiet}>
      {text}
    </AppText>
  );
}

const styles = StyleSheet.create({
  text: {
    flex: 1,
    fontFamily: MONO,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
    textAlignVertical: "top",
  },
  status: {
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  quiet: { paddingHorizontal: 16, paddingVertical: 6 },
});

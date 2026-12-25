import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/host-notifications";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ComputerClient } from "../../client";
import { type as text, useAppearance } from "../appearance";
import { AppText, haptic, PrimaryButton } from "../shell/controls";
import { useNavigator } from "../shell/navigator";
import { Group, Row, SkeletonRows } from "../shell/rows";
import { toast } from "../shell/toast";
import { failureText, watchChat, type ChatPlace } from "./writes";

/** Asks before something that cannot be undone or that stops work. */
export function Confirm({
  title,
  body,
  action,
  destructive,
  refused,
  failure,
  run,
  children,
}: {
  title: string;
  body: string;
  action: string;
  destructive: boolean;
  /** Why it cannot be done now, in place of an enabled button. */
  refused: string | null;
  /** Said when `run` fails without words of its own. */
  failure: string;
  run: () => Promise<void>;
  children?: ReactNode;
}) {
  const go = useNavigator();
  const { bottom } = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  async function start() {
    setBusy(true);
    setFailed(null);
    try {
      await run();
      haptic("success");
      if (shown.current) go.back();
    } catch (error) {
      const message = failureText(error, failure);
      if (!shown.current) {
        toast({ message, tone: "error" });
        return;
      }
      haptic("error");
      setFailed(message);
      setBusy(false);
    }
  }
  const problem = refused ?? failed;
  return (
    <View style={[styles.sheet, { paddingBottom: Math.max(bottom, 16) }]}>
      <AppText kind="title" accessibilityRole="header">
        {title}
      </AppText>
      <AppText kind="body" tone="muted">
        {body}
      </AppText>
      {children}
      {problem !== null && (
        <AppText kind="subhead" tone="error" accessibilityRole="alert">
          {problem}
        </AppText>
      )}
      <View style={styles.buttons}>
        <PrimaryButton
          label={action}
          kind={destructive ? "destructive" : "primary"}
          busy={busy}
          disabled={refused !== null}
          onPress={() => void start()}
        />
        <PrimaryButton
          label="Cancel"
          kind="secondary"
          onPress={() => go.back()}
        />
      </View>
    </View>
  );
}

export function Rename({
  label,
  value,
  save,
}: {
  label: string;
  value: string;
  save: (name: string) => Promise<void>;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const [name, setName] = useState(value);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const next = name.trim();
  async function submit() {
    if (busy) return;
    if (!next || next === value) {
      go.back();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await save(next);
      go.back();
    } catch (error) {
      setFailed(failureText(error, "Couldn’t rename it. Try again."));
      setBusy(false);
    }
  }
  return (
    <View style={[styles.sheet, { paddingBottom: Math.max(bottom, 16) }]}>
      <AppText kind="title" accessibilityRole="header">
        {label}
      </AppText>
      <TextInput
        accessibilityLabel={label}
        autoFocus
        selectTextOnFocus
        clearButtonMode="while-editing"
        returnKeyType="done"
        value={name}
        onChangeText={setName}
        onSubmitEditing={() => void submit()}
        style={[
          text.body,
          styles.field,
          { color: colors.text, backgroundColor: colors.fill },
        ]}
      />
      {failed !== null && (
        <AppText kind="subhead" tone="error" accessibilityRole="alert">
          {failed}
        </AppText>
      )}
      <PrimaryButton
        label="Save"
        busy={busy}
        disabled={!next}
        onPress={() => void submit()}
      />
    </View>
  );
}

const modes: readonly {
  readonly mode: NotificationWatchMode;
  readonly title: string;
}[] = [
  { mode: "automatic", title: "Automatic" },
  { mode: "watch", title: "Watch" },
  { mode: "mentions", title: "Mentions only" },
  { mode: "mute", title: "Mute" },
];

/** Which notifications a chat sends, or the whole task when `chatId` is null. */
export function NotificationChoice({
  computer,
  place,
}: {
  computer: ComputerClient;
  place: Omit<ChatPlace, "chatId"> & { readonly chatId: string | null };
}) {
  const [mode, setMode] = useState<NotificationWatchMode | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { bottom } = useSafeAreaInsets();
  const { taskId, chatId, hostId } = place;
  useEffect(() => {
    let shown = true;
    void watchChat(computer, { taskId, chatId, hostId }, null).then(
      (current) => shown && setMode(current),
      () => shown && setFailed(true),
    );
    return () => {
      shown = false;
    };
  }, [computer, taskId, chatId, hostId, attempt]);
  function choose(next: NotificationWatchMode) {
    if (mode === null || next === mode) return;
    haptic("selection");
    setMode(next);
    void watchChat(computer, place, next).then(setMode, (error: unknown) => {
      setMode(mode);
      toast({
        tone: "error",
        message: failureText(error, "Couldn’t save notification settings."),
      });
    });
  }
  return (
    <View style={{ paddingTop: 8, paddingBottom: Math.max(bottom, 12) }}>
      <AppText kind="title" accessibilityRole="header" style={styles.title}>
        Notifications
      </AppText>
      <Group>
        {failed ? (
          <Row
            title="Couldn’t load settings. Try again"
            symbol="arrow.clockwise"
            onPress={() => {
              setFailed(false);
              setAttempt((count) => count + 1);
            }}
          />
        ) : mode === null ? (
          <SkeletonRows count={modes.length} />
        ) : (
          modes.map((option) => (
            <Row
              key={option.mode}
              title={option.title}
              trailing={option.mode === mode ? "check" : undefined}
              onPress={() => choose(option.mode)}
            />
          ))
        )}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: 20, paddingTop: 12, gap: 14 },
  buttons: { gap: 10, paddingTop: 6 },
  field: {
    minHeight: 50,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  title: { paddingHorizontal: 20 },
});

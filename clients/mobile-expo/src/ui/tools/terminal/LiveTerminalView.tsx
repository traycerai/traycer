import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { common, useAppearance } from "../../appearance";
import { AppText, IconButton, PrimaryButton, toast } from "../../parts";
import { useScreenActive } from "../../shell/stack";
import type { TerminalAuthority } from "./authority";
import { EditMenu, type EditAction, type MenuPlace } from "./EditMenu";
import { FindBar, type Found } from "./FindBar";
import { KeyBar } from "./KeyBar";
import type { Origin } from "./origins";
import { useLook } from "./look";
import type { Command, PageEvent } from "./page/protocol";
import { LiveTerminal, type LiveState } from "./session";
import { useKeyboardHeight } from "./keyboard";
import { TerminalPage, type PageHandle } from "./TerminalPage";

// `KEYBOARD_FOCUS_LAYOUT_HEIGHT_LIMIT_PX` of the reference app.
const KEYBOARD_FOCUS_HEIGHT = 405;

/** One terminal, attached while it is in front and the app is in use. */
export function LiveTerminalView({
  authority,
  terminalId,
  durable,
  title,
  origin,
  signInAgain,
  onDeath,
  openLink,
  finding,
  endFind,
  onClosed,
  quote,
  onKeyboard,
}: {
  authority: TerminalAuthority;
  terminalId: string;
  durable: boolean;
  title: string;
  origin: Origin;
  signInAgain: (providerId: ProviderId) => Promise<void>;
  /** Its shell failed, or it could not be reconnected. At most once. */
  onDeath: (cause: NonNullable<LiveState["death"]>) => void;
  openLink: (url: string) => void;
  finding: boolean;
  endFind: () => void;
  /** The shell ended normally, or someone closed the terminal. */
  onClosed: () => void;
  /** Null where there is no chat to quote to. */
  quote: ((text: string) => void) | null;
  onKeyboard: (open: boolean) => void;
}) {
  const { colors } = useAppearance();
  const { top, bottom } = useSafeAreaInsets();
  const window = useWindowDimensions();
  const look = useLook();
  const active = useScreenActive();
  const page = useRef<PageHandle>(null);
  const send = (command: Command) => page.current?.send(command);
  const [terminal] = useState(
    () => new LiveTerminal(authority, terminalId, durable, send),
  );
  const state = useSyncExternalStore(terminal.subscribe, terminal.getState);
  const keyboard = useKeyboardHeight();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [menu, setMenu] = useState<
    (MenuPlace & { word: boolean; selected: boolean }) | null
  >(null);
  const [found, setFound] = useState<Found | null>(null);
  const [atEnd, setAtEnd] = useState(true);

  useEffect(() => {
    if (!active) return;
    terminal.resume();
    return () => terminal.pause();
  }, [active, terminal]);
  const signIn = origin?.kind === "sign-in" ? origin.providerId : null;
  useEffect(() => {
    // An ended sign-in stays: this screen is where it is started again.
    if (state.phase === "closed" && signIn === null) onClosed();
  }, [state.phase]);
  useEffect(() => {
    if (state.death) onDeath(state.death);
  }, [state.death]);
  useEffect(() => {
    if (state.inputLostAt)
      toast({
        tone: "error",
        message: "Some of what you typed didn’t reach the terminal.",
      });
  }, [state.inputLostAt]);
  useEffect(() => onKeyboard(keyboard > 0), [keyboard > 0]);

  async function paste() {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) send({ type: "paste", text });
    } catch {
      toast({ tone: "error", message: "Couldn’t read the clipboard." });
    }
  }
  async function copy(text: string, by: "person" | "program") {
    if (!text) return;
    try {
      await Clipboard.setStringAsync(text);
      if (by === "person") toast({ message: "Copied", tone: "success" });
    } catch {
      if (by === "person")
        toast({ tone: "error", message: "Couldn’t copy the selection." });
    }
  }
  function onEvent(event: PageEvent) {
    terminal.onPage(event);
    switch (event.type) {
      case "menu":
        return setMenu(event);
      case "dismissMenu":
        return setMenu(null);
      case "selection":
        if (event.purpose === "copy") void copy(event.text, "person");
        else quote?.(event.text);
        return;
      case "clipboard":
        return void copy(event.text, "program");
      case "link":
        return openLink(event.url);
      case "found":
        return setFound(event);
      case "scrolled":
        return setAtEnd(event.atEnd);
    }
  }
  const actions: EditAction[] = [];
  const command = (title: string, value: Command) =>
    actions.push({ title, onPress: () => send(value) });
  if (menu?.selected) {
    command("Copy", { type: "readSelection", purpose: "copy" });
    if (quote) command("Send to…", { type: "readSelection", purpose: "quote" });
  } else if (menu?.word) command("Select", { type: "selectWord" });
  command("Select All", { type: "selectAll" });
  actions.push({ title: "Paste", onPress: () => void paste() });

  return (
    <View
      style={[
        common.fill,
        {
          backgroundColor: colors.background,
          paddingBottom: keyboard ? keyboard + 6 : Math.max(6, bottom),
        },
      ]}
    >
      <View
        style={common.fill}
        onLayout={({ nativeEvent }) => setSize(nativeEvent.layout)}
      >
        <TerminalPage
          ref={page}
          look={look}
          label={title}
          onEvent={onEvent}
          onLost={() => terminal.pageLost()}
        />
        {!atEnd && state.phase === "live" && (
          <View
            style={[
              styles.toEnd,
              { backgroundColor: colors.row, borderColor: colors.border },
            ]}
          >
            <IconButton
              symbol="arrow.down.to.line"
              label="Scroll to the newest output"
              onPress={() => send({ type: "scrollToEnd" })}
            />
          </View>
        )}
        {menu && (
          <EditMenu
            at={menu}
            bounds={size}
            actions={actions}
            close={() => setMenu(null)}
          />
        )}
        {signIn !== null && signInEnded(state) ? (
          <SignInEnded start={() => signInAgain(signIn)} />
        ) : (
          <Cover
            state={state}
            setup={origin?.kind === "setup"}
            reconnect={terminal.reconnect}
            close={onClosed}
          />
        )}
      </View>
      {finding && (
        <FindBar
          placeholder="Find in terminal"
          found={found}
          search={(query) =>
            send(
              query
                ? { type: "find", query, forward: true, incremental: true }
                : { type: "endFind" },
            )
          }
          step={(query, forward) =>
            send({ type: "find", query, forward, incremental: false })
          }
          close={endFind}
        />
      )}
      {!finding && (
        <KeyBar
          short={
            keyboard > 0 &&
            window.width > window.height &&
            window.height - top - keyboard <= KEYBOARD_FOCUS_HEIGHT
          }
          send={send}
        />
      )}
    </View>
  );
}

function signInEnded({ phase, death }: LiveState) {
  return phase === "closed" || phase === "unavailable" || death === "exit";
}

function SignInEnded({ start }: { start: () => Promise<void> }) {
  const { colors } = useAppearance();
  const [busy, setBusy] = useState(false);
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        styles.cover,
        { backgroundColor: colors.background },
      ]}
    >
      <AppText kind="subhead" tone="muted">
        Sign-in terminal ended.
      </AppText>
      <PrimaryButton
        kind="secondary"
        label="Start again"
        busy={busy}
        onPress={() => {
          setBusy(true);
          start().catch(() => {
            setBusy(false);
            toast({
              tone: "error",
              message: "Couldn’t open a sign-in terminal.",
            });
          });
        }}
      />
    </View>
  );
}

function Cover({
  state,
  setup,
  reconnect,
  close,
}: {
  state: LiveState;
  setup: boolean;
  reconnect: () => void;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const { phase, overlay, error } = state;
  const waiting =
    phase === "starting"
      ? "Starting terminal session…"
      : overlay === "recovering"
        ? "Reconnecting and resuming the session…"
        : overlay === "reconnecting"
          ? "Reconnecting…"
          : null;
  const problem =
    phase === "failed"
      ? {
          text: `Failed to start terminal: ${error}`,
          label: "Retry",
          act: reconnect,
        }
      : phase === "unavailable"
        ? {
            text: setup
              ? "Setup terminal is unavailable. Retry setup from the agent’s setup controls."
              : "This terminal is no longer running.",
            label: "Close",
            act: close,
          }
        : overlay === "lost"
          ? {
              text: "This session disconnected and could not be restarted. It may have ended while the app was asleep.",
              label: "Reconnect",
              act: reconnect,
            }
          : null;
  if (!waiting && !problem) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        StyleSheet.absoluteFill,
        styles.cover,
        { backgroundColor: colors.background + "d9" },
      ]}
    >
      {problem ? (
        <>
          <AppText kind="subhead" tone="muted" style={styles.words}>
            {problem.text}
          </AppText>
          <PrimaryButton
            kind="secondary"
            label={problem.label}
            onPress={problem.act}
          />
        </>
      ) : (
        <View style={styles.waiting}>
          <ActivityIndicator color={colors.muted} />
          <AppText kind="subhead" tone="muted">
            {waiting}
          </AppText>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingHorizontal: 28,
  },
  words: { textAlign: "center" },
  waiting: { flexDirection: "row", alignItems: "center", gap: 10 },
  toEnd: {
    position: "absolute",
    right: 14,
    bottom: 10,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
});

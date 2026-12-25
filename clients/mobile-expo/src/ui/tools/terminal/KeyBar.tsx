import type { SFSymbol } from "expo-symbols";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  consumeTerminalKeyBarModifiers,
  getTerminalKeyBarModifiers,
  subscribeTerminalKeyBarModifiers,
  toggleTerminalKeyBarModifier,
} from "@/lib/terminals/terminal-key-bar-latch";
import type { TerminalKeyBarActionKey } from "@/lib/terminals/terminal-key-sequences";
import { useAppearance } from "../../appearance";
import { Symbol } from "../../parts";
import type { Command } from "./page/protocol";

const REPEAT_DELAY_MS = 350;
const REPEAT_EVERY_MS = 60;

type Key = { name: string; label?: string; symbol?: SFSymbol } & (
  | { key: TerminalKeyBarActionKey; repeats?: boolean }
  | { modifier: "ctrl" | "alt" | "shift" }
);
const escape: Key = { key: "escape", name: "Escape", label: "Esc" };
const tab: Key = { key: "tab", name: "Tab", label: "Tab" };
const ctrl: Key = { modifier: "ctrl", name: "Control modifier", label: "Ctrl" };
const alt: Key = { modifier: "alt", name: "Alt modifier", label: "Alt" };
const shift: Key = {
  modifier: "shift",
  name: "Shift modifier",
  label: "Shift",
};
const up: Key = {
  key: "arrow-up",
  name: "Arrow up",
  symbol: "arrow.up",
  repeats: true,
};
const down: Key = {
  key: "arrow-down",
  name: "Arrow down",
  symbol: "arrow.down",
  repeats: true,
};
const left: Key = {
  key: "arrow-left",
  name: "Arrow left",
  symbol: "arrow.left",
  repeats: true,
};
const right: Key = {
  key: "arrow-right",
  name: "Arrow right",
  symbol: "arrow.right",
  repeats: true,
};
const backspace: Key = {
  key: "backspace",
  name: "Backspace",
  symbol: "delete.left",
  repeats: true,
};
const space: Key = { key: "space", name: "Space", label: "Space" };
const enter: Key = { key: "enter", name: "Enter", label: "Enter" };
const twoRows = [
  [escape, tab, ctrl, up, shift, backspace],
  [alt, space, left, down, right, enter],
];
const oneRow = [[escape, tab, ctrl, alt, left, down, up, right]];

/** The keys a phone keyboard lacks. A modifier stays lit until the next key. */
export function KeyBar({
  short,
  send,
}: {
  /** The keyboard leaves room for one row only. */
  short: boolean;
  send: (command: Command) => void;
}) {
  const latched = useSyncExternalStore(
    subscribeTerminalKeyBarModifiers,
    getTerminalKeyBarModifiers,
  );
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The one row has no Shift key to show that it is on.
  useEffect(() => {
    if (short && getTerminalKeyBarModifiers().shift)
      toggleTerminalKeyBarModifier("shift");
  }, [short]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      consumeTerminalKeyBarModifiers();
    },
    [],
  );
  function type(key: TerminalKeyBarActionKey) {
    send({ type: "key", key, modifiers: consumeTerminalKeyBarModifiers() });
  }
  function repeat(key: TerminalKeyBarActionKey) {
    type(key);
    timer.current = setTimeout(() => repeat(key), REPEAT_EVERY_MS);
  }
  function press(item: Key) {
    if ("modifier" in item) return toggleTerminalKeyBarModifier(item.modifier);
    clearTimeout(timer.current);
    type(item.key);
    if (item.repeats)
      timer.current = setTimeout(() => repeat(item.key), REPEAT_DELAY_MS);
  }
  return (
    <View style={styles.bar}>
      {(short ? oneRow : twoRows).map((row, index) => (
        <View key={index} style={styles.row}>
          {row.map((item) => (
            <KeyCap
              key={item.name}
              item={item}
              on={"modifier" in item && latched[item.modifier]}
              press={() => press(item)}
              release={() => clearTimeout(timer.current)}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function KeyCap({
  item,
  on,
  press,
  release,
}: {
  item: Key;
  on: boolean;
  press: () => void;
  release: () => void;
}) {
  const { colors } = useAppearance();
  const color = on ? colors.onPrimary : colors.text;
  return (
    <Pressable
      accessibilityRole="keyboardkey"
      accessibilityLabel={item.name}
      accessibilityState={"modifier" in item ? { selected: on } : undefined}
      onPressIn={press}
      onPressOut={release}
      style={({ pressed }) => [
        styles.key,
        {
          backgroundColor: on
            ? colors.primary
            : pressed
              ? colors.selected
              : colors.fill,
        },
      ]}
    >
      {item.symbol ? (
        <Symbol name={item.symbol} size={16} weight="medium" color={color} />
      ) : (
        <Text maxFontSizeMultiplier={1.2} style={[styles.label, { color }]}>
          {item.label}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 6, paddingTop: 6, gap: 6 },
  row: { flexDirection: "row", gap: 6 },
  key: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderCurve: "continuous",
  },
  label: { fontSize: 15, fontWeight: "500" },
});

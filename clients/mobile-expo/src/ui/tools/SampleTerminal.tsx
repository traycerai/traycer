import { type ComponentRef, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { common, useAppearance } from "../appearance";
import type { SampleShell } from "./sample";

const full = [
  ["Esc", "Tab", "Ctrl", "↑", "Shift", "⌫"],
  ["Alt", "Space", "←", "↓", "→", "Enter"],
];
const compact = [["Esc", "Tab", "Ctrl", "Alt", "←", "↓", "↑", "→"]];
const mono = {
  fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  fontSize: 13,
  lineHeight: 19,
};

// This prompt only edits local text. It has no transport or command runner.
export function SampleTerminal({ terminal }: { terminal: SampleShell }) {
  const { colors } = useAppearance();
  const { height } = useWindowDimensions();
  const [open, focus] = useState(false);
  const [input, type] = useState("");
  const [cursor, move] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [position, seek] = useState(0);
  const [modifier, latch] = useState("");
  const [output, show] = useState(
    terminal.id === "shop"
      ? "$ bun dev\n\n  Local   http://localhost:3000/\n\n  GET /checkout  200\n"
      : terminal.id === "test"
        ? "$ bun test checkout\n\n✓ guest checkout\n✓ saved address\n\n2 passed\n"
        : "",
  );
  const log = useRef<ComponentRef<typeof ScrollView>>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  function edit(value: string, at: number) {
    type(value);
    move(at);
    latch("");
  }
  function submit() {
    const answer =
      input.trim() === "pwd"
        ? terminal.cwd
        : input.trim()
          ? "Sample terminal · Try pwd or clear."
          : "";
    show(
      input.trim() === "clear"
        ? ""
        : (output + "$ " + input + "\n" + (answer ? answer + "\n" : "")).slice(
            -16000,
          ),
    );
    const next = [...history, input].slice(-50);
    setHistory(next);
    seek(next.length);
    edit("", 0);
  }
  function press(key: string) {
    if (key === "Ctrl" || key === "Alt" || key === "Shift") {
      latch(modifier === key ? "" : key);
      return;
    }
    if (key === "Esc") return edit("", 0);
    if (key === "Enter") return submit();
    if (key === "←" || key === "→") {
      const delta =
        modifier === "Alt" || modifier === "Ctrl" ? input.length : 1;
      return edit(
        input,
        Math.min(
          input.length,
          Math.max(0, cursor + (key === "←" ? -delta : delta)),
        ),
      );
    }
    if (key === "↑" || key === "↓") {
      const index = Math.min(
        history.length,
        Math.max(0, position + (key === "↑" ? -1 : 1)),
      );
      const next = history[index] ?? "";
      seek(index);
      return edit(next, next.length);
    }
    const start = key === "⌫" ? Math.max(0, cursor - 1) : cursor;
    const insert = key === "Space" ? " " : key === "Tab" ? "\t" : "";
    edit(
      input.slice(0, start) + insert + input.slice(cursor),
      start + insert.length,
    );
  }
  return (
    <KeyboardAvoidingView
      style={common.fill}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        ref={log}
        style={common.fill}
        contentContainerStyle={{ paddingHorizontal: 12 }}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() =>
          log.current?.scrollToEnd({ animated: false })
        }
      >
        {!!output && (
          <Text selectable style={[mono, { color: colors.text }]}>
            {output}
          </Text>
        )}
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={[mono, { color: colors.text }]}>$ </Text>
          <TextInput
            ref={field}
            accessibilityLabel="Sample terminal input"
            style={[common.fill, mono, { color: colors.text, minHeight: 42 }]}
            value={input}
            autoCapitalize="none"
            autoCorrect={false}
            submitBehavior="submit"
            onSubmitEditing={submit}
            onFocus={() => focus(true)}
            onBlur={() => focus(false)}
            selection={{ start: cursor, end: cursor }}
            onSelectionChange={(e) => move(e.nativeEvent.selection.end)}
            onChangeText={(value) => {
              const added = value.slice(
                cursor,
                cursor + Math.max(0, value.length - input.length),
              );
              if (modifier === "Ctrl" && added.toLowerCase() === "c")
                return edit("", 0);
              const next =
                modifier === "Shift"
                  ? input.slice(0, cursor) +
                    added.toUpperCase() +
                    value.slice(cursor + added.length)
                  : value;
              edit(next, Math.max(0, cursor + next.length - input.length));
            }}
          />
        </View>
      </ScrollView>
      {(open && height < 680 ? compact : full).map((row) => (
        <View
          key={row[0]}
          style={{
            flexDirection: "row",
            paddingHorizontal: 5,
            gap: 4,
            marginBottom: 4,
          }}
        >
          {row.map((key) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: modifier === key }}
              onPress={() => {
                field.current?.focus();
                press(key);
              }}
              style={({ pressed }) => [
                common.fill,
                {
                  borderRadius: 7,
                  minHeight: 44,
                  justifyContent: "center",
                  alignItems: "center",
                  backgroundColor:
                    pressed || modifier === key
                      ? colors.selected
                      : colors.surface,
                },
              ]}
            >
              <Text style={{ color: colors.text, fontSize: 14 }}>{key}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </KeyboardAvoidingView>
  );
}

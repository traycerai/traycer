import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  AppState,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextStyle,
} from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../../appearance";
import { IconButton } from "../../parts";
import {
  addLink,
  continueList,
  toggleLines,
  toggleSign,
  type Typed,
} from "./document/format";

export interface BlockEditorHandle {
  readonly change: (edit: (typed: Typed) => Typed) => void;
}

/**
 * One part of a document as a text field, where the part stood. What was typed
 * is handed back once, when the field closes or the app goes to the background.
 */
export function BlockEditor({
  ref,
  initial,
  code,
  placeholder,
  style,
  onEnd,
}: {
  ref: Ref<BlockEditorHandle>;
  initial: string;
  code: boolean;
  placeholder: string;
  style: TextStyle;
  onEnd: (text: string) => void;
}) {
  const { colors } = useAppearance();
  const [text, setText] = useState(initial);
  /** Set for one drawing, to move the caret after a button changed the text. */
  const [selection, setSelection] = useState<
    { start: number; end: number } | undefined
  >(undefined);
  const latest = useRef<Typed>({
    text: initial,
    start: initial.length,
    end: initial.length,
  });
  const ended = useRef(false);

  function end(): void {
    if (ended.current) return;
    ended.current = true;
    onEnd(latest.current.text);
  }
  const leave = useEffectEvent(end);
  // A layout effect, because the document closes in an ordinary one.
  useLayoutEffect(() => () => leave(), []);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background") leave();
    });
    return () => listener.remove();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      change(edit) {
        const next = edit(latest.current);
        latest.current = next;
        setText(next.text);
        setSelection({ start: next.start, end: next.end });
      },
    }),
    [],
  );

  return (
    <TextInput
      accessibilityLabel="Text"
      multiline
      autoFocus
      scrollEnabled={false}
      autoCorrect={!code}
      autoCapitalize={code ? "none" : "sentences"}
      spellCheck={!code}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      value={text}
      selection={selection}
      onChangeText={(typed) => {
        const next =
          (code ? null : continueList(latest.current.text, typed)) ?? typed;
        latest.current = { ...latest.current, text: next };
        setText(next);
      }}
      onSelectionChange={({ nativeEvent }) => {
        latest.current = { ...latest.current, ...nativeEvent.selection };
        setSelection(undefined);
      }}
      onBlur={end}
      style={[
        style,
        styles.field,
        { color: colors.text, backgroundColor: colors.fill },
      ]}
    />
  );
}

/** What can be done to the words in the open field, over the keyboard. */
export function FormatBar({
  code,
  onChange,
  onDone,
}: {
  /** Code has no formatting. */
  code: boolean;
  onChange: BlockEditorHandle["change"];
  onDone: () => void;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return (
    <KeyboardStickyView
      offset={{ closed: 0, opened: bottom }}
      style={styles.float}
    >
      <View
        style={[
          styles.bar,
          {
            paddingBottom: bottom,
            backgroundColor: colors.sheet,
            borderTopColor: colors.border,
          },
        ]}
      >
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          style={styles.tools}
        >
          {!code && (
            <>
              <IconButton
                symbol="textformat.size"
                label="Heading"
                onPress={() =>
                  onChange((typed) => toggleLines(typed, "heading"))
                }
              />
              <IconButton
                symbol="bold"
                label="Bold"
                onPress={() => onChange((typed) => toggleSign(typed, "**"))}
              />
              <IconButton
                symbol="italic"
                label="Italic"
                onPress={() => onChange((typed) => toggleSign(typed, "*"))}
              />
              <IconButton
                symbol="strikethrough"
                label="Strikethrough"
                onPress={() => onChange((typed) => toggleSign(typed, "~~"))}
              />
              <IconButton
                symbol="chevron.left.forwardslash.chevron.right"
                label="Code"
                onPress={() => onChange((typed) => toggleSign(typed, "`"))}
              />
              <IconButton
                symbol="link"
                label="Link"
                onPress={() => onChange(addLink)}
              />
              <IconButton
                symbol="list.bullet"
                label="Bulleted list"
                onPress={() =>
                  onChange((typed) => toggleLines(typed, "bullets"))
                }
              />
              <IconButton
                symbol="list.number"
                label="Numbered list"
                onPress={() =>
                  onChange((typed) => toggleLines(typed, "numbers"))
                }
              />
              <IconButton
                symbol="checklist"
                label="Task list"
                onPress={() => onChange((typed) => toggleLines(typed, "tasks"))}
              />
              <IconButton
                symbol="text.quote"
                label="Quote"
                onPress={() => onChange((typed) => toggleLines(typed, "quote"))}
              />
            </>
          )}
        </ScrollView>
        <IconButton
          symbol="keyboard.chevron.compact.down"
          label="Done"
          onPress={onDone}
        />
      </View>
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  field: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingHorizontal: 10,
    marginHorizontal: -10,
    marginTop: 10,
    borderRadius: 10,
    borderCurve: "continuous",
  },
  float: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tools: { flex: 1 },
});

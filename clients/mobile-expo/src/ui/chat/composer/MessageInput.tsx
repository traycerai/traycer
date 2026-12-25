import {
  type ComponentRef,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { StyleSheet, Text, TextInput, useWindowDimensions } from "react-native";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useAppearance } from "../../appearance";
import type { DraftDocument } from "./document";
import type { Field } from "./field";

/** The prompt text size setting that draws at the size iOS uses. */
const USUAL_SETTING = 14;
const FONT_SIZE = 17;
const LINE_HEIGHT = 22;
const EDGE = 13;
const LARGEST_SCALE = 1.6;

export interface PromptText {
  readonly fontSize: number;
  readonly lineHeight: number;
  /** How tall a field of one line is, with the system's text size applied. */
  readonly oneLine: number;
}

/** The size of the words in a message field. */
export function usePromptText(): PromptText {
  const chosen = useThemeLibraryStore((state) => state.promptFontSize);
  const { fontScale } = useWindowDimensions();
  return useMemo(() => {
    const by = chosen / USUAL_SETTING;
    const lineHeight = Math.round(LINE_HEIGHT * by);
    return {
      fontSize: Math.round(FONT_SIZE * by),
      lineHeight,
      oneLine:
        2 * EDGE + Math.ceil(lineHeight * Math.min(fontScale, LARGEST_SCALE)),
    };
  }, [chosen, fontScale]);
}

export interface InputHandle {
  readonly focus: () => void;
  readonly blur: () => void;
}

/** The words with each mention and command drawn as one coloured name. */
function spans(doc: DraftDocument, color: string) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const token of doc.tokens) {
    if (token.start > from) parts.push(doc.text.slice(from, token.start));
    parts.push(
      <Text key={token.start} style={{ color }}>
        {doc.text.slice(token.start, token.end)}
      </Text>,
    );
    from = token.end;
  }
  if (from < doc.text.length) parts.push(doc.text.slice(from));
  return parts;
}

/**
 * The native text view of a message field. It is the one view a keystroke
 * draws again: everything around it reads only what it shows.
 */
export function MessageInput({
  ref,
  field,
  text,
  label,
  placeholder,
  editable,
  expanded,
  scrolls,
  sideRoom,
  onFocus,
  onBlur,
  onContentHeight,
}: {
  ref: Ref<InputHandle>;
  field: Field;
  text: PromptText;
  /** What VoiceOver calls the field. */
  label: string;
  placeholder: string;
  editable: boolean;
  /** False draws one line beside the field's buttons. */
  expanded: boolean;
  scrolls: boolean;
  /** Room for the buttons on each side while it is one line. */
  sideRoom: { readonly left: number; readonly right: number };
  onFocus: () => void;
  onBlur: () => void;
  onContentHeight: (height: number) => void;
}) {
  const { colors, dark } = useAppearance();
  const doc = useSyncExternalStore(field.subscribe, field.read);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => input.current?.focus(),
      blur: () => input.current?.blur(),
    }),
    [],
  );
  useLayoutEffect(() => {
    const caret = field.takePlaced();
    if (caret === null) return;
    // After the text itself has reached the native view.
    const frame = requestAnimationFrame(() =>
      input.current?.setSelection(caret.start, caret.end),
    );
    return () => cancelAnimationFrame(frame);
  }, [doc, field]);
  const drawn = useMemo(
    () => (doc.tokens.length ? spans(doc, colors.accent) : null),
    [doc, colors.accent],
  );
  return (
    <TextInput
      ref={input}
      multiline
      value={drawn === null ? doc.text : undefined}
      editable={editable}
      scrollEnabled={expanded && scrolls}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      accessibilityLabel={label}
      keyboardAppearance={dark ? "dark" : "light"}
      maxFontSizeMultiplier={LARGEST_SCALE}
      onChangeText={(words) => field.type(words)}
      onSelectionChange={({ nativeEvent }) =>
        field.select(nativeEvent.selection)
      }
      onContentSizeChange={({ nativeEvent }) =>
        onContentHeight(nativeEvent.contentSize.height)
      }
      onFocus={onFocus}
      onBlur={() => {
        field.flush();
        onBlur();
      }}
      style={[
        styles.input,
        {
          color: colors.text,
          fontSize: text.fontSize,
          lineHeight: text.lineHeight,
          minHeight: text.oneLine,
        },
        !expanded && {
          paddingLeft: sideRoom.left,
          paddingRight: sideRoom.right,
        },
      ]}
    >
      {drawn}
    </TextInput>
  );
}

const styles = StyleSheet.create({
  input: {
    flexGrow: 1,
    flexShrink: 1,
    paddingHorizontal: 16,
    paddingVertical: EDGE,
    letterSpacing: -0.3,
    textAlignVertical: "top",
  },
});

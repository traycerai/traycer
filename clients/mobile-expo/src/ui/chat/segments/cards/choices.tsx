import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Glyph, selection } from "../../Chrome";
import { Markdown } from "../../Markdown";
import { useCardControl, useCardField } from "./clearance";
import { Disclosure, useCardColors } from "./kit";

/** An inset group: rows share one surface and are split by hairlines. */
export function Group({ children }: { children: ReactNode }) {
  const colors = useCardColors();
  const control = useCardControl();
  return (
    <View
      ref={control}
      style={[styles.group, { backgroundColor: colors.raised }]}
    >
      {children}
    </View>
  );
}

export function Separator() {
  const colors = useCardColors();
  return (
    <View style={[styles.separator, { backgroundColor: colors.hairline }]} />
  );
}

/** One option: the whole row picks it. */
export function Option({
  label,
  description,
  preview,
  selected,
  several,
  recommended,
  disabled,
  press,
}: {
  label: string;
  description: string | null;
  preview: string | null;
  selected: boolean;
  /** Whether more than one can be picked, which changes the mark's shape. */
  several: boolean;
  recommended: boolean;
  disabled: boolean;
  press: () => void;
}) {
  const colors = useCardColors();
  const mark = selected
    ? several
      ? ({ name: "checkmark.square.fill", fallback: "check-square" } as const)
      : ({ name: "checkmark.circle.fill", fallback: "check-circle" } as const)
    : several
      ? ({ name: "square", fallback: "square" } as const)
      : ({ name: "circle", fallback: "circle" } as const);
  return (
    <View>
      <Pressable
        accessibilityRole={several ? "checkbox" : "radio"}
        accessibilityLabel={recommended ? label + ", Recommended" : label}
        accessibilityHint={description ?? undefined}
        accessibilityState={{ checked: selected, disabled }}
        disabled={disabled}
        onPress={() => {
          selection();
          press();
        }}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: colors.hairline },
          disabled && !selected && styles.faded,
        ]}
      >
        <Glyph
          name={mark.name}
          fallback={mark.fallback}
          size={22}
          color={selected ? colors.link : colors.muted}
        />
        <View style={styles.words}>
          <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
          {description === null || description.length === 0 ? null : (
            <Text style={[styles.description, { color: colors.muted }]}>
              {description}
            </Text>
          )}
        </View>
        {recommended ? (
          <Glyph
            name="star.fill"
            fallback="star"
            size={14}
            color={colors.notice}
          />
        ) : null}
      </Pressable>
      {preview === null || preview.length === 0 ? null : (
        <View style={styles.preview}>
          <Disclosure label="Preview">
            <Markdown
              text={preview}
              size="compact"
              tone="received"
              selectable
            />
          </Disclosure>
        </View>
      )}
    </View>
  );
}

/** A typed answer that grows with its text, up to six lines. */
export function AnswerField({
  label,
  value,
  placeholder,
  disabled,
  autoFocus,
  change,
}: {
  label: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  autoFocus: boolean;
  change: (text: string) => void;
}) {
  return (
    <Field
      accessibilityLabel={label}
      value={value}
      placeholder={placeholder}
      editable={!disabled}
      autoFocus={autoFocus}
      multiline
      onChangeText={change}
    />
  );
}

export function Field(props: ComponentProps<typeof TextInput>) {
  const colors = useCardColors();
  const control = useCardControl();
  const { focused, onFocus, onBlur } = useCardField();
  return (
    <View ref={control}>
      <TextInput
        placeholderTextColor={colors.muted}
        keyboardAppearance={colors.dark ? "dark" : "light"}
        selectionColor={colors.link}
        {...props}
        onFocus={onFocus}
        onBlur={onBlur}
        style={[
          styles.field,
          {
            color: colors.text,
            backgroundColor: colors.raised,
            borderColor: focused ? colors.link : "transparent",
          },
          props.style,
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { borderRadius: 14, borderCurve: "continuous", overflow: "hidden" },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  words: { flex: 1, gap: 2 },
  label: { fontSize: 17, lineHeight: 22 },
  description: { fontSize: 13, lineHeight: 18 },
  preview: { paddingLeft: 46, paddingRight: 12, paddingBottom: 10 },
  faded: { opacity: 0.5 },
  field: {
    minHeight: 48,
    maxHeight: 156,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 17,
    lineHeight: 22,
  },
});

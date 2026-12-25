import { ClipboardPasteButton, isPasteButtonAvailable } from "expo-clipboard";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import type { CodePasteField as ReferenceField } from "@/components/settings/panels/code-paste-field";
import { useAppearance } from "../../../appearance";
import { AppText, PrimaryButton } from "../../../shell/controls";

export { CodePasteRestartNotice } from "@/components/settings/panels/code-paste-field";

/** Google takes a code or a whole address. Claude's code has two parts around a `#`. */
function sendable(typed: string, isGoogle: boolean): string | null {
  const text = typed.trim();
  if (text === "") return null;
  if (isGoogle) return typed;
  const hash = text.indexOf("#");
  return hash > 0 && hash < text.length - 1 ? text : null;
}

/** Where the code from a provider's sign-in page goes. A paste sends it at once. */
export function CodePasteField({
  codePaste,
  disabled,
  visibleLabel,
}: ComponentProps<typeof ReferenceField>) {
  const { colors, dark } = useAppearance();
  const [typed, setTyped] = useState("");
  const sent = useRef(false);
  const isGoogle = codePaste.providerId === "antigravity";
  const locked = codePaste.phase !== "idle";
  const ready = sendable(typed, isGoogle);
  const label = isGoogle ? "Paste the code or final URL" : "Paste the code";
  useEffect(() => {
    if (codePaste.submitError !== null && !locked) sent.current = false;
  }, [codePaste.submitError, locked]);

  function send(code: string | null) {
    if (code === null || disabled || locked || sent.current) return;
    sent.current = true;
    codePaste.submit(code);
  }
  function change(text: string, pasted: boolean) {
    if (locked) return;
    setTyped(text);
    codePaste.touch();
    if (pasted) send(sendable(text, isGoogle));
  }

  return (
    <View style={styles.field}>
      {visibleLabel && (
        <AppText kind="footnote" weight="600">
          {label}
        </AppText>
      )}
      <View style={[styles.box, { backgroundColor: colors.fill }]}>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect={false}
          clearButtonMode="while-editing"
          editable={!disabled && !locked}
          keyboardAppearance={dark ? "dark" : "light"}
          keyboardType="ascii-capable"
          placeholder={isGoogle ? "Code or final URL" : "Code"}
          placeholderTextColor={colors.muted}
          returnKeyType="go"
          secureTextEntry={locked}
          spellCheck={false}
          submitBehavior="submit"
          value={typed}
          onFocus={codePaste.touch}
          onChangeText={(text) => change(text, text.length > typed.length + 1)}
          onSubmitEditing={() => send(ready)}
          style={[styles.input, { color: colors.text }]}
        />
        {typed === "" && isPasteButtonAvailable && (
          <ClipboardPasteButton
            accessibilityLabel="Paste"
            acceptedContentTypes={["plain-text", "url"]}
            backgroundColor={colors.primary}
            foregroundColor={colors.onPrimary}
            cornerStyle="capsule"
            displayMode="labelOnly"
            onPress={(pasted) => {
              if (pasted.type === "text") change(pasted.text, true);
            }}
            style={styles.paste}
          />
        )}
      </View>
      {!locked && typed.trim() !== "" && ready === null && (
        <AppText kind="footnote" tone="muted">
          The code should look like abc123#xyz789.
        </AppText>
      )}
      {codePaste.submitError !== null && (
        <AppText kind="footnote" tone="error" accessibilityRole="alert">
          Couldn’t send the code to the sign-in process. Try again.
        </AppText>
      )}
      {typed !== "" && (
        <PrimaryButton
          label="Submit code"
          busy={locked}
          disabled={disabled || ready === null}
          onPress={() => send(ready)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { alignSelf: "stretch", gap: 8 },
  box: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingLeft: 14,
    paddingRight: 7,
  },
  input: { flex: 1, minHeight: 50, fontFamily: "Menlo", fontSize: 15 },
  paste: { width: 84, height: 36 },
});

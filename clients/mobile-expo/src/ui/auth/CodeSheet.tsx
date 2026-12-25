import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { recordStep } from "../../native/diagnostics/record";
import { useAppearance } from "../appearance";
import { AppText, haptic, PrimaryButton } from "../shell/controls";
import { Sheet } from "../shell/sheet";
import { readLinkCode } from "./link-code";
import { codeNotice, type CodeNotice } from "./messages";

interface CodeFormProps {
  /** The code is being checked. */
  readonly busy: boolean;
  readonly notice: CodeNotice | null;
  /** The person changed the code, so the notice is about an older one. */
  readonly onEdit: () => void;
  readonly onSubmit: (code: string) => void;
}

export function CodeSheet({
  onClose,
  ...form
}: CodeFormProps & { onClose: () => void }) {
  return (
    <Sheet title="Enter code" detents="fit" onClose={onClose}>
      <CodeForm {...form} />
    </Sheet>
  );
}

function CodeForm({ busy, notice, onEdit, onSubmit }: CodeFormProps) {
  const { colors, dark } = useAppearance();
  const [entry, setEntry] = useState("");
  const [rejected, setRejected] = useState<"not-a-code" | "other-app" | null>(
    null,
  );
  const empty = entry.trim() === "";
  const shown = rejected ?? notice;
  function send() {
    if (empty || busy) return;
    const read = readLinkCode(entry);
    if (read.kind !== "code") {
      recordStep("Sign-in", `the typed text was refused: ${read.kind}`);
      haptic("error");
      setRejected(read.kind);
      return;
    }
    onSubmit(read.code);
  }
  return (
    <View style={styles.form}>
      <AppText kind="subhead" tone="muted" style={styles.center}>
        On your desktop, open Settings → Link mobile app, then type the code
        shown under the QR.
      </AppText>
      <TextInput
        accessibilityLabel="Link code"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        autoFocus
        clearButtonMode="while-editing"
        keyboardAppearance={dark ? "dark" : "light"}
        keyboardType="ascii-capable"
        maxLength={512}
        placeholder="XXXXX-XXXXX"
        placeholderTextColor={colors.muted}
        returnKeyType="go"
        spellCheck={false}
        submitBehavior="submit"
        value={entry}
        onChangeText={(text) => {
          setEntry(text);
          setRejected(null);
          onEdit();
        }}
        onSubmitEditing={send}
        style={[
          styles.input,
          {
            color: colors.text,
            backgroundColor: colors.fill,
            borderColor:
              shown === null || shown === "camera-failed"
                ? "transparent"
                : colors.danger,
          },
        ]}
      />
      {shown !== null && (
        <View>
          <AppText
            kind="footnote"
            tone="error"
            accessibilityRole="alert"
            style={styles.center}
          >
            {codeNotice(shown)}
          </AppText>
          <CopyDetails problem={codeNotice(shown)} color={colors.muted} />
        </View>
      )}
      <PrimaryButton
        label="Sign in"
        busy={busy}
        disabled={empty}
        onPress={send}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 24 },
  center: { textAlign: "center" },
  input: {
    minHeight: 56,
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: 1,
    paddingHorizontal: 16,
    fontFamily: "Menlo",
    fontSize: 22,
    letterSpacing: 1.5,
    textAlign: "center",
  },
});

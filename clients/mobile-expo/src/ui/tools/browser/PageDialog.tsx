import { useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { type, useAppearance } from "../../appearance";
import { AppText, PrimaryButton } from "../../parts";
import { Sheet } from "../../shell/sheet";
import type { PageEvent } from "./page/protocol";

export type PageDialogFacts = NonNullable<
  Extract<PageEvent, { type: "dialog" }>["dialog"]
>;

const TITLES: Partial<Record<PageDialogFacts["type"], string>> = {
  alert: "Alert",
  prompt: "Prompt",
};

/** A web page's own alert, confirm or prompt. */
export function PageDialog({
  dialog,
  answer,
}: {
  dialog: PageDialogFacts;
  answer: (accept: boolean, text: string | null) => void;
}) {
  const isAlert = dialog.type === "alert";
  return (
    <Sheet
      title={TITLES[dialog.type] ?? "Confirm"}
      detents="fit"
      // An alert has one way out, so closing it is that.
      onClose={() => answer(isAlert, null)}
    >
      <Body dialog={dialog} answer={answer} />
    </Sheet>
  );
}

function Body({
  dialog,
  answer,
}: {
  dialog: PageDialogFacts;
  answer: (accept: boolean, text: string | null) => void;
}) {
  const { colors } = useAppearance();
  const isPrompt = dialog.type === "prompt";
  const [text, setText] = useState(dialog.defaultValue);
  const accept = () => answer(true, isPrompt ? text : null);
  return (
    <View style={styles.body}>
      <ScrollView style={styles.message}>
        <AppText kind="body" selectable>
          {dialog.message}
        </AppText>
      </ScrollView>
      {isPrompt && (
        <TextInput
          accessibilityLabel="Prompt response"
          autoFocus
          maxLength={dialog.maxLength ?? undefined}
          returnKeyType="done"
          value={text}
          onChangeText={setText}
          onSubmitEditing={accept}
          style={[
            type.body,
            styles.field,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
      )}
      <View style={styles.actions}>
        {dialog.type !== "alert" && (
          <PrimaryButton
            kind="secondary"
            label="Cancel"
            style={styles.action}
            onPress={() => answer(false, null)}
          />
        )}
        <PrimaryButton label="OK" style={styles.action} onPress={accept} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 16 },
  message: { maxHeight: 260, flexGrow: 0 },
  field: {
    minHeight: 46,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 12,
  },
  actions: { flexDirection: "row", gap: 10 },
  action: { flex: 1 },
});

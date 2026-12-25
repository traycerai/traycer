import { useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import { LABEL_COLORS } from "@/components/organization/label-colors";
import {
  LABEL_NAME_MAX_LENGTH,
  nextUnusedLabelColor,
  refusesSystemLabelName,
  SYSTEM_LABEL_NAME_REFUSAL,
} from "@/components/organization/label-editing";
import type { ComputerClient } from "../../../client";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { AppText, Group, haptic, Row, Symbol, toast } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { LabelDot } from "../history/marks";
import { organizationOf, ownLabels } from "./organization";

export type LabelEdit =
  /** `taskId` gets the new label, when there is one. */
  | {
      readonly kind: "create";
      readonly taskId: string | null;
      readonly name: string;
    }
  | { readonly kind: "edit"; readonly label: LabelDefinition }
  | {
      readonly kind: "copy";
      readonly taskId: string;
      readonly label: TaskLabel;
    };

const words = {
  create: {
    title: "New label",
    save: "Create",
    footer: undefined,
  },
  edit: {
    title: "Edit label",
    save: "Save",
    footer: "Changes apply to every task using this label.",
  },
  copy: {
    title: "Copy to my labels",
    save: "Copy",
    footer:
      "Create an independent label in your catalog. The task’s labels stay the same.",
  },
};

/** One label's name and colour, on a screen of its own. */
export function LabelEditor({
  computer,
  edit,
}: {
  computer: ComputerClient;
  edit: LabelEdit;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const organization = organizationOf(computer);
  const own = ownLabels(useReadable(organization));
  const source = edit.kind === "create" ? null : edit.label;
  const [name, setName] = useState(
    edit.kind === "create" ? edit.name : edit.label.name,
  );
  const [color, setColor] = useState(
    () => source?.color ?? nextUnusedLabelColor(own),
  );
  const [busy, setBusy] = useState(false);
  const typed = name.trim();
  const editing = edit.kind === "edit" ? edit.label : null;
  const taken = own.find(
    (label) =>
      label.labelId !== editing?.labelId &&
      labelNameKey(label.name) === labelNameKey(typed),
  );
  const refusal = refusesSystemLabelName(typed, editing?.name ?? null)
    ? SYSTEM_LABEL_NAME_REFUSAL
    : // A label being created is already among the person's own.
      taken && !busy
      ? `You already have a label named “${taken.name}”.`
      : null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      haptic("success");
      go.back();
    } catch (error) {
      setBusy(false);
      toast({
        message:
          error instanceof Error
            ? error.message
            : "Couldn’t save organization changes.",
        tone: "error",
      });
    }
  };
  const copy = (
    copied: Extract<LabelEdit, { kind: "copy" }>,
    choice:
      | { kind: "reuse"; labelId: string }
      | { kind: "create"; labelId: string; name: string },
  ) =>
    run(() =>
      organization.command({
        kind: "catalog",
        command: {
          operation: "copy",
          taskId: copied.taskId,
          sourceOwnerId: copied.label.ownerId,
          sourceLabelId: copied.label.labelId,
          choice,
        },
      }),
    );
  const save = () => {
    if (edit.kind === "copy")
      return copy(edit, {
        kind: "create",
        labelId: crypto.randomUUID(),
        name: typed,
      });
    if (
      edit.kind === "edit" &&
      typed === edit.label.name &&
      color === edit.label.color
    ) {
      go.back();
      return Promise.resolve();
    }
    return run(async () => {
      const labelId = editing?.labelId ?? crypto.randomUUID();
      const next = { labelId, name: typed, color };
      await organization.command({
        kind: "catalog",
        command: editing
          ? { operation: "update", ...next }
          : { operation: "create", ...next },
      });
      if (edit.kind !== "create" || edit.taskId === null) return;
      // The label exists now, so a failed attach leaves it in the list.
      await organization
        .command({
          kind: "labels",
          taskId: edit.taskId,
          operations: [{ operation: "attach", labelId }],
        })
        .catch(() =>
          toast({
            message: "The label was created but not put on this task.",
            tone: "error",
          }),
        );
    });
  };
  const askDelete = (label: LabelDefinition) =>
    Alert.alert(`Delete “${label.name}” from every task?`, undefined, [
      { text: "Keep", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          void run(() =>
            organization.command({
              kind: "catalog",
              command: { operation: "delete", labelId: label.labelId },
            }),
          ),
      },
    ]);
  const { title, save: verb, footer } = words[edit.kind];
  useBar({
    title,
    right: [
      {
        label: verb,
        prominent: true,
        disabled: busy || !typed || refusal !== null,
        onPress: () => void save(),
      },
    ],
  });

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    >
      <Group footer={refusal ? undefined : footer}>
        <View style={styles.field}>
          <LabelDot color={color} />
          <TextInput
            accessibilityLabel="Label name"
            autoFocus={edit.kind === "create"}
            clearButtonMode="while-editing"
            editable={!busy}
            maxLength={LABEL_NAME_MAX_LENGTH}
            placeholder="Name"
            placeholderTextColor={colors.muted}
            returnKeyType="done"
            value={name}
            onChangeText={setName}
            style={[styles.input, { color: colors.text }]}
          />
        </View>
      </Group>
      {refusal && (
        <AppText kind="footnote" tone="error" style={styles.refusal}>
          {refusal}
        </AppText>
      )}
      {edit.kind === "copy" ? (
        taken && (
          <Group>
            <Row
              title="Use existing label"
              tone="accent"
              disabled={busy}
              onPress={() =>
                void copy(edit, { kind: "reuse", labelId: taken.labelId })
              }
            />
          </Group>
        )
      ) : (
        <Group title="Color">
          <View accessibilityRole="radiogroup" style={styles.swatches}>
            {LABEL_COLORS.map((choice) => {
              const chosen = choice.value === color.toLowerCase();
              return (
                <Pressable
                  key={choice.value}
                  accessibilityRole="radio"
                  accessibilityLabel={choice.name}
                  accessibilityState={{ checked: chosen, disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    haptic("selection");
                    setColor(choice.value);
                  }}
                  style={[styles.swatch, { backgroundColor: choice.value }]}
                >
                  {chosen && (
                    <Symbol
                      name="checkmark"
                      size={16}
                      weight="bold"
                      color="#000000"
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        </Group>
      )}
      {editing && (
        <Group>
          <Row
            title="Delete label"
            tone="error"
            disabled={busy}
            onPress={() => askDelete(editing)}
          />
        </Group>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingBottom: 32 },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
  },
  input: { flex: 1, fontSize: 17, paddingVertical: 12 },
  refusal: { marginHorizontal: 32, marginTop: 8 },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 12, padding: 16 },
  swatch: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
});

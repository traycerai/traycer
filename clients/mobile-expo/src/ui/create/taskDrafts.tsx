import { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { useAppearance } from "../appearance";
import { Button, layout } from "../parts";
import { Sheet } from "./sheet";

export interface TaskDrafts {
  text: string;
  saved: readonly string[];
}

export function nextDraft(previous: TaskDrafts, selected: string): TaskDrafts {
  const saved = previous.text.trim()
    ? [previous.text, ...previous.saved]
    : previous.saved;
  return {
    text: selected,
    saved: [...new Set(saved)].filter((value) => value !== selected),
  };
}

export function DraftControl({
  draft,
  update,
  disabled,
}: {
  draft: TaskDrafts;
  update: (value: TaskDrafts) => void;
  disabled: boolean;
}) {
  const { colors } = useAppearance();
  const [open, show] = useState(false);
  const rows = [
    ...new Set(draft.text.trim() ? [draft.text, ...draft.saved] : draft.saved),
  ];
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Drafts"
        disabled={disabled}
        onPress={() => show(true)}
        hitSlop={7}
        style={[
          layout.row,
          {
            position: "absolute",
            right: 12,
            top: -13,
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: 15,
            paddingHorizontal: 9,
            paddingVertical: 4,
          },
        ]}
      >
        <Feather name="layers" size={13} color={colors.muted} />
        <Text
          style={{
            color: colors.muted,
            fontFamily: "Figtree_500Medium",
            fontSize: 12,
          }}
        >
          Drafts{rows.length ? "  " + rows.length : ""}
        </Text>
      </Pressable>
      {open && (
        <Sheet title="Drafts" close={() => show(false)}>
          {!rows.length && (
            <Text
              style={[
                layout.label,
                {
                  color: colors.muted,
                  textAlign: "center",
                  paddingVertical: 24,
                },
              ]}
            >
              No drafts here yet
            </Text>
          )}
          {rows.map((value) => (
            <View key={value} style={layout.line}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: draft.text === value }}
                style={{ flex: 1, paddingVertical: 10 }}
                onPress={() => {
                  update(nextDraft(draft, value));
                  show(false);
                }}
              >
                <Text
                  numberOfLines={2}
                  style={[layout.label, { color: colors.text }]}
                >
                  {value}
                </Text>
              </Pressable>
              <Button
                icon="trash-2"
                label="Delete draft"
                onPress={() =>
                  Alert.alert("Delete draft?", undefined, [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Delete",
                      style: "destructive",
                      onPress: () =>
                        update({
                          text: draft.text === value ? "" : draft.text,
                          saved: draft.saved.filter((entry) => entry !== value),
                        }),
                    },
                  ])
                }
              />
            </View>
          ))}
        </Sheet>
      )}
    </>
  );
}

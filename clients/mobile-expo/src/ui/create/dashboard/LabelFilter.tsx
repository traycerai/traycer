import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  FACTORY_WORK_LABEL_FILTER_MAX,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import {
  parseWorkLabel,
  sameWorkLabel,
  suggestedWorkLabels,
  workLabelDisplay,
  workLabelKey,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, Chip, Group, haptic, Row } from "../../parts";
import { useBar } from "../../shell/bar";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import { Link } from "./Card";
import { useWorkItems } from "./reads";
import { TaskScopeProvider } from "./scope";

const SUGGESTIONS_MAX = 8;

interface LabelQuestion {
  readonly computer: ComputerClient;
  readonly task: TaskRef;
  readonly range: DashboardPeriodRange;
  /** The labels already filtered by. */
  readonly labels: readonly FactoryWorkLabel[];
}

/** Asks for one more label to filter by; `onClose` runs either way. */
export function askForLabel(
  navigator: Navigator,
  question: LabelQuestion & {
    readonly onAdd: (label: FactoryWorkLabel) => void;
    readonly onClose: () => void;
  },
) {
  const { computer, task, range, labels, onAdd, onClose } = question;
  navigator.present({
    title: "Filter by label",
    detents: "half",
    onClose,
    render: () => (
      <TaskScopeProvider computer={computer} task={task}>
        <LabelPicker range={range} labels={labels} onAdd={onAdd} />
      </TaskScopeProvider>
    ),
  });
}

function LabelPicker({
  range,
  labels,
  onAdd,
}: {
  range: DashboardPeriodRange;
  labels: readonly FactoryWorkLabel[];
  onAdd: (label: FactoryWorkLabel) => void;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const { data } = useWorkItems({
    windowDays: range.windowDays,
    basis: "delivered",
    state: null,
    kinds: null,
    labels: labels.length === 0 ? null : labels,
    limit: FACTORY_ITEMS_WIDGET_LIMIT_MAX,
    enabled: true,
  });
  const suggestions = useMemo(
    () => suggestedWorkLabels(data?.items ?? [], labels, draft),
    [data, draft, labels],
  );
  const add = (label: FactoryWorkLabel) => {
    haptic("selection");
    onAdd(label);
    navigator.back();
  };
  const submit = () => {
    const typed = draft.trim().toLowerCase();
    const label =
      suggestions.find(
        (entry) => workLabelDisplay(entry).toLowerCase() === typed,
      ) ?? parseWorkLabel(draft);
    if (label === null) setInvalid(true);
    else add(label);
  };
  useBar({
    title: "Filter by label",
    right: [
      {
        label: "Add",
        prominent: true,
        disabled: draft.trim() === "",
        onPress: submit,
      },
    ],
  });
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    >
      <View style={styles.entry}>
        <TextInput
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Filter work by label"
          placeholder="key: value"
          placeholderTextColor={colors.muted}
          returnKeyType="done"
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            setInvalid(false);
          }}
          onSubmitEditing={submit}
          submitBehavior="submit"
          style={[
            styles.field,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
        {invalid && (
          <AppText kind="caption" tone="error" accessibilityRole="alert">
            Write a label as key: value.
          </AppText>
        )}
      </View>
      {suggestions.length > 0 && (
        <Group title="On this work">
          {suggestions.slice(0, SUGGESTIONS_MAX).map((label) => (
            <Row
              key={workLabelKey(label)}
              title={workLabelDisplay(label)}
              onPress={() => add(label)}
            />
          ))}
        </Group>
      )}
    </ScrollView>
  );
}

/**
 * The labels the open tab is filtered by, for this visit only. Every one must
 * match; a figure no label can narrow says so in its place.
 */
export function LabelFilter({
  labels,
  onChange,
  onAdd,
}: {
  labels: readonly FactoryWorkLabel[];
  onChange: (labels: readonly FactoryWorkLabel[]) => void;
  onAdd: () => void;
}) {
  return (
    <View style={styles.filter}>
      {labels.map((label) => (
        <View
          key={workLabelKey(label)}
          accessible
          accessibilityRole="button"
          accessibilityLabel={`Remove filter ${workLabelDisplay(label)}`}
          onAccessibilityTap={() => onChange(without(labels, label))}
        >
          <Chip
            symbol="xmark"
            label={workLabelDisplay(label)}
            onPress={() => onChange(without(labels, label))}
          />
        </View>
      ))}
      {labels.length < FACTORY_WORK_LABEL_FILTER_MAX && (
        <Link label="Add a label" onPress={onAdd} />
      )}
    </View>
  );
}

function without(
  labels: readonly FactoryWorkLabel[],
  gone: FactoryWorkLabel,
): readonly FactoryWorkLabel[] {
  return labels.filter((label) => !sameWorkLabel(label, gone));
}

const styles = StyleSheet.create({
  page: { paddingTop: 8, paddingBottom: 40 },
  entry: { paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
  field: {
    minHeight: 44,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    fontSize: 17,
  },
  filter: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
});

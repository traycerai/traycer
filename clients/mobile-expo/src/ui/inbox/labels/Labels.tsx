import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import { LABEL_NAME_MAX_LENGTH } from "@/components/organization/label-editing";
import { compareLabels } from "@/components/organization/label-order";
import { labelOwnerName } from "@/components/organization/organization-label-owner";
import type { ComputerClient } from "../../../client";
import { useReadable } from "../../../live/directory/use-readable";
import { useAppearance } from "../../appearance";
import { useCollaborators } from "../../chat/task-people";
import {
  EmptyState,
  Group,
  haptic,
  IconButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { LabelDot } from "../history/marks";
import { LabelEditor, type LabelEdit } from "./LabelEditor";
import { organizationOf, ownLabels } from "./organization";

const NO_LABELS: readonly TaskLabel[] = [];
const keyOf = (label: LabelDefinition) => `${label.ownerId}:${label.labelId}`;

function useEditor(computer: ComputerClient) {
  const go = useNavigator();
  return (edit: LabelEdit) =>
    go.push({
      title: "Label",
      render: () => <LabelEditor computer={computer} edit={edit} />,
    });
}

/** One task's labels: the person's own to put on or take off, then the rest. */
export function TaskLabels({
  computer,
  taskId,
  canEdit,
}: {
  computer: ComputerClient;
  taskId: string;
  canEdit: boolean;
}) {
  const { colors } = useAppearance();
  const edit = useEditor(computer);
  const organization = organizationOf(computer);
  const view = useReadable(organization);
  useEffect(() => organization.watchTasks([taskId]), [organization, taskId]);
  const applied = Object.hasOwn(view.taskLabels, taskId)
    ? view.taskLabels[taskId]?.labels
    : undefined;
  const { userId } = view;
  const own = ownLabels(view);
  const shared = useMemo(
    () =>
      (applied ?? NO_LABELS)
        .filter((label) => label.kind === "custom" && label.ownerId !== userId)
        .sort(compareLabels(userId)),
    [applied, userId],
  );
  const imported = (applied ?? NO_LABELS).find(
    (label) => label.kind === "system" && label.systemKey === "imported",
  );
  const people = useCollaborators(computer, taskId, shared.length > 0);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  useBar({
    title: "Labels",
    search: { placeholder: "Search labels", onChange: setQuery },
  });
  const wanted = query.trim().toLocaleLowerCase();
  const found = (label: LabelDefinition) =>
    label.name.toLocaleLowerCase().includes(wanted);
  const shownOwn = own.filter(found);
  const shownShared = shared.filter(found);
  const onTask = new Set((applied ?? NO_LABELS).map(keyOf));
  const editsTask = view.supported && applied !== undefined && canEdit;

  const toggle = async (label: LabelDefinition) => {
    const { labelId, ownerId } = label;
    haptic("selection");
    setBusy((held) => new Set(held).add(labelId));
    try {
      await organization.command({
        kind: "labels",
        taskId,
        operations: [
          onTask.has(keyOf(label))
            ? { operation: "remove", ownerId, labelId }
            : { operation: "attach", labelId },
        ],
      });
    } catch (error) {
      toast({
        message:
          error instanceof Error
            ? error.message
            : "Couldn’t save organization changes.",
        tone: "error",
      });
    } finally {
      setBusy((held) => {
        const next = new Set(held);
        next.delete(labelId);
        return next;
      });
    }
  };
  const changesOwn = view.supported && canEdit;
  if (view.catalog === null) return <SkeletonRows count={6} />;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={styles.page}
    >
      {(shownOwn.length > 0 || changesOwn) && (
        <Group>
          {shownOwn.map((label) => {
            const isOn = onTask.has(keyOf(label));
            return (
              <Row
                key={label.labelId}
                title={label.name}
                leading={<LabelDot color={label.color} />}
                disabled={!editsTask || busy.has(label.labelId)}
                selected={isOn}
                onPress={() => void toggle(label)}
                trailing={
                  <View style={styles.trailing}>
                    {busy.has(label.labelId) ? (
                      <ActivityIndicator size="small" color={colors.muted} />
                    ) : (
                      isOn && (
                        <Symbol
                          name="checkmark"
                          size={16}
                          weight="semibold"
                          color={colors.accent}
                        />
                      )
                    )}
                    {changesOwn && (
                      <IconButton
                        symbol="pencil"
                        label={`Edit ${label.name}`}
                        onPress={() => edit({ kind: "edit", label })}
                      />
                    )}
                  </View>
                }
              />
            );
          })}
          {changesOwn && (
            <Row
              title="New label"
              symbol="plus"
              tone="accent"
              onPress={() =>
                edit({
                  kind: "create",
                  taskId,
                  name: shownOwn.length
                    ? ""
                    : query.trim().slice(0, LABEL_NAME_MAX_LENGTH),
                })
              }
            />
          )}
        </Group>
      )}
      {shownShared.length > 0 && (
        <Group title="Labels from others">
          {shownShared.map((label) => {
            const owner =
              people.find((person) => person.userId === label.ownerId)
                ?.displayName ?? labelOwnerName(label, userId);
            return (
              <Row
                key={keyOf(label)}
                title={label.name}
                subtitle={owner}
                leading={<LabelDot color={label.color} />}
                trailing={
                  <Symbol name="doc.on.doc" size={15} color={colors.muted} />
                }
                disabled={!view.supported}
                onPress={() => edit({ kind: "copy", taskId, label })}
              />
            );
          })}
        </Group>
      )}
      {imported && found(imported) && (
        <Group title="System labels">
          <Row
            title={imported.name}
            leading={<LabelDot color={imported.color} />}
            trailing={<Symbol name="lock" size={14} color={colors.muted} />}
          />
        </Group>
      )}
      {wanted !== "" &&
        !shownOwn.length &&
        !shownShared.length &&
        !(imported && found(imported)) && (
          <EmptyState symbol="tag" title="No labels match" />
        )}
    </ScrollView>
  );
}

/** Every label the person has, to rename, recolour or delete. */
export function ManageLabels({ computer }: { computer: ComputerClient }) {
  const edit = useEditor(computer);
  const view = useReadable(organizationOf(computer));
  const own = ownLabels(view);
  const create = () => edit({ kind: "create", taskId: null, name: "" });
  useBar({
    title: "Labels",
    right: view.supported
      ? [{ label: "New label", symbol: "plus", onPress: create }]
      : [],
  });
  if (view.catalog === null) return <SkeletonRows count={6} />;
  if (!own.length)
    return (
      <EmptyState
        symbol="tag"
        title="No labels yet"
        action={
          view.supported ? { label: "New label", onPress: create } : undefined
        }
      />
    );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <Group footer="Edits apply everywhere your labels are used. Deleting a label removes it from every task.">
        {own.map((label) => (
          <Row
            key={label.labelId}
            title={label.name}
            leading={<LabelDot color={label.color} />}
            trailing="chevron"
            disabled={!view.supported}
            onPress={() => edit({ kind: "edit", label })}
          />
        ))}
      </Group>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingBottom: 32 },
  trailing: { flexDirection: "row", alignItems: "center", gap: 6 },
});

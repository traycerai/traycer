import { useMemo, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { AppText, PrimaryButton, toast } from "../../../parts";
import { Group, Note, Page, Row, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { targetsOf, useDeleting } from "./actions";
import { consentForAll, droppedMessage } from "./consent";
import { startDeletes } from "./deletes";
import type { ListingSource } from "./listing";
import { canSelect, checkingReason, rowsOf } from "./model";

/** Says what deleting several worktrees costs, then deletes them. */
export function BulkDelete({
  source,
  remote,
  paths,
  visible,
  onStarted,
}: {
  source: ListingSource;
  remote: Remote | null;
  paths: ReadonlySet<string>;
  /** The rows the list showed, to say which of them stay. */
  visible: ReadonlySet<string>;
  onStarted: () => void;
}) {
  const { back } = useSettings();
  const { entries, overlays } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  );
  const deleting = useDeleting(remote);
  const rows = useMemo(() => rowsOf(entries, overlays), [entries, overlays]);
  const chosen = rows.filter((row) => paths.has(row.path));
  const targets = chosen.filter((row) => canSelect(row, deleting));
  const consent = consentForAll(
    targets,
    rows.filter((row) => visible.has(row.path)),
  );
  const checking = checkingReason(targets);

  function confirm() {
    const dropped = chosen.filter((row) => !targets.includes(row));
    if (dropped.length > 0)
      toast({ message: droppedMessage(dropped), tone: "error" });
    if (remote === null)
      toast({ message: "Sample mode has no worktrees to delete." });
    else startDeletes(remote, targetsOf(targets), true);
    onStarted();
    back();
  }

  if (targets.length === 0)
    return (
      <Page>
        <Note>None of these worktrees can be deleted any more.</Note>
      </Page>
    );
  return (
    <Page>
      <View style={styles.words}>
        <AppText kind="headline" accessibilityRole="header">
          {consent.title}
        </AppText>
        <AppText kind="subhead" tone="muted">
          {consent.message}
        </AppText>
        {consent.warnings.map((warning) => (
          <AppText key={warning} kind="subhead" tone="notice">
            {warning}
          </AppText>
        ))}
        {consent.caveat !== null && (
          <AppText kind="subhead" tone="muted">
            {consent.caveat}
          </AppText>
        )}
        {consent.left !== null && (
          <AppText kind="footnote" tone="muted">
            {consent.left}
          </AppText>
        )}
      </View>
      <PrimaryButton
        kind="destructive"
        label={consent.action}
        disabled={checking !== null}
        onPress={confirm}
      />
      {checking !== null && (
        <Note>
          Checking worktree status. You can delete once the check finishes.
        </Note>
      )}
      <Group title="Worktrees">
        {consent.paths.map((path) => (
          <Row key={path} label={path} />
        ))}
      </Group>
    </Page>
  );
}

const styles = StyleSheet.create({
  words: { gap: 10, paddingHorizontal: 16 },
});

import type { SFSymbol } from "expo-symbols";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { pendingChangesLabel } from "@/components/epic-canvas/panels/pending-changes-label";
import type { ComputerClient, Task } from "../../../client";
import { exportEveryArtifact } from "../../resources/artifacts/export";
import type { MenuItem } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import type { TaskLive } from "../live";
import { PendingChanges } from "./PendingChanges";
import { StatusSheet } from "./StatusSheet";
import { useSyncStatus } from "./use-status";
import { asksToLook, type Severity } from "./words";

const SYMBOL: Record<Severity, SFSymbol> = {
  steady: "checkmark.icloud",
  activity: "arrow.clockwise.icloud",
  warning: "exclamationmark.icloud",
  danger: "exclamationmark.icloud",
};

/** How the task is syncing, and what the person can do about it, as menu rows. */
export function useSyncMenu(
  computer: ComputerClient,
  task: Task,
  live: TaskLive,
): { readonly items: readonly MenuItem[]; readonly trouble: string | null } {
  const go = useNavigator();
  const [exporting, setExporting] = useState(false);
  const { words, exportable } = useSyncStatus(computer, task.id, live);
  const { severity, text, details, announcement } = words;
  const shown = computer.remote !== null && live.status !== "loading";
  const says = shown ? announcement : null;
  useEffect(() => {
    if (says !== null) AccessibilityInfo.announceForAccessibility(says);
  }, [says]);
  if (!shown) return { items: [], trouble: null };
  const looks = asksToLook(severity);
  const { remote } = computer;
  const { refusedChanges } = live.sync;
  return {
    trouble: looks ? text : null,
    items: [
      {
        title: text,
        symbol: SYMBOL[severity],
        disabled: !looks && details.length === 0,
        onPress: () =>
          go.present({
            title: "Sync",
            detents: "fit",
            render: () => <StatusSheet computer={computer} taskId={task.id} />,
          }),
      },
      ...(refusedChanges.length > 0
        ? [
            {
              title: pendingChangesLabel(refusedChanges.length),
              symbol: "clock.badge.exclamationmark",
              onPress: () =>
                go.present({
                  title: "Pending changes",
                  detents: "half",
                  render: () => (
                    <PendingChanges computer={computer} taskId={task.id} />
                  ),
                }),
            } satisfies MenuItem,
          ]
        : []),
      ...(exportable && remote !== null
        ? [
            {
              title: "Export artifacts",
              symbol: "square.and.arrow.up",
              disabled: exporting,
              onPress: () => {
                setExporting(true);
                void exportEveryArtifact(remote, task.id, task.title).finally(
                  () => setExporting(false),
                );
              },
            } satisfies MenuItem,
          ]
        : []),
    ],
  };
}

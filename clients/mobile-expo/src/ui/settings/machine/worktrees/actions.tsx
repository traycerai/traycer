import { useCallback, useMemo } from "react";
import { Linking } from "react-native";
import * as Clipboard from "expo-clipboard";
import { worktreePrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import { openTarget } from "../../../shell/targets";
import { toast, type MenuItem } from "../../../parts";
import { confirmDestructive, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { useHeld } from "../cell";
import { consentFor, droppedMessage } from "./consent";
import {
  deletes,
  isOver,
  startDeletes,
  type Deletes,
  type DeleteTarget,
} from "./deletes";
import type { ListingSource } from "./listing";
import {
  canSelect,
  isChecking,
  rowsOf,
  type Entry,
  type WorktreeRow,
} from "./model";
import { ScriptsSheet } from "./scripts";

/** What a page of one computer's worktrees works with. */
export interface HostWorktrees {
  readonly source: ListingSource;
  /** Null in the sample. */
  readonly remote: Remote | null;
  /** The computer's name, as said in a sentence. */
  readonly name: string;
  /** The person may change this environment's configuration. */
  readonly editable: boolean;
}

export function currentRows(source: ListingSource): readonly WorktreeRow[] {
  const { entries, overlays } = source.getSnapshot();
  return rowsOf(entries, overlays);
}

/** Paths being deleted, and those deleted that the list has yet to drop. */
function deletingIn(
  { runs }: Deletes,
  hostId: string | null,
): ReadonlySet<string> {
  return new Set(
    runs
      .filter(
        (run) =>
          run.hostId === hostId && (!isOver(run) || run.status === "done"),
      )
      .map((run) => run.entry.worktreePath),
  );
}

export function deletingPaths(remote: Remote): ReadonlySet<string> {
  return deletingIn(deletes.get(), remote.hostId);
}

export function useDeleting(remote: Remote | null): ReadonlySet<string> {
  const held = useHeld(deletes);
  const hostId = remote?.hostId ?? null;
  return useMemo(() => deletingIn(held, hostId), [held, hostId]);
}

export function targetsOf(
  rows: readonly WorktreeRow[],
): readonly DeleteTarget[] {
  return rows.map((row) => ({ entry: row.entry, stopOwners: false }));
}

const sampleOnly = () =>
  toast({ message: "Sample mode has no worktrees to delete." });

export function useWorktreeActions({
  source,
  remote,
  editable,
}: HostWorktrees): RowActions {
  const { present } = useSettings();
  const remove = useCallback(
    (asked: WorktreeRow) => {
      const ask = (row: WorktreeRow) => {
        const consent = consentFor(row);
        confirmDestructive({
          ...consent,
          onConfirm: () => {
            if (remote === null) {
              sampleOnly();
              return;
            }
            const now = currentRows(source).find(
              (other) => other.path === row.path,
            );
            const ready =
              now !== undefined &&
              !isChecking(now) &&
              canSelect(now, deletingPaths(remote));
            if (!ready) {
              toast({ message: droppedMessage([now ?? row]), tone: "error" });
              return;
            }
            // Agreement covers what was said, so newly found losses are asked about.
            if (consentFor(now).message !== consent.message) ask(now);
            else startDeletes(remote, targetsOf([now]), false);
          },
        });
      };
      ask(asked);
    },
    [remote, source],
  );
  const review = useCallback(
    (entry: Entry) =>
      present({
        title: "Manage setup and teardown scripts",
        detents: [0.75, 1],
        body: (
          <ScriptsSheet
            hostId={remote?.hostId ?? ""}
            entry={entry}
            editable={editable}
          />
        ),
      }),
    [present, remote, editable],
  );
  return useMemo(() => ({ remove, review }), [remove, review]);
}

export interface RowActions {
  /** Asks first, then deletes. */
  readonly remove: (row: WorktreeRow) => void;
  readonly review: (entry: Entry) => void;
}

export function openTask(taskId: string, title: string | null) {
  openTarget({ kind: "chat", taskId, title, chatId: null, focus: null });
}

export function openLink(url: string) {
  Linking.openURL(url).catch(() =>
    toast({ message: "Couldn’t open the link.", tone: "error" }),
  );
}

export function copyPath(path: string) {
  void Clipboard.setStringAsync(path).then(() =>
    toast({ message: "Copied worktree path", tone: "success" }),
  );
}

export function menuFor(
  row: WorktreeRow,
  titles: ReadonlyMap<string, string>,
  editable: boolean,
  { remove, review }: RowActions,
): readonly MenuItem[] {
  const { entry, known, path } = row;
  const tasks = [...new Set(entry.owners.map((owner) => owner.epicId))].flatMap(
    (id) => {
      const title = titles.get(id);
      return title === undefined ? [] : [{ id, title }];
    },
  );
  return [
    ...tasks.map(({ id, title }): MenuItem => ({
      title: `Open ${title}`,
      symbol: "arrow.up.forward",
      onPress: () => openTask(id, title),
    })),
    ...worktreePrReferences([known ?? entry]).map(
      ({ label, state, url }): MenuItem => ({
        title: `Open pull request ${label}`,
        subtitle: prStates[state],
        symbol: "arrow.triangle.pull",
        onPress: () => openLink(url),
      }),
    ),
    {
      title: "Copy path",
      symbol: "doc.on.doc",
      onPress: () => copyPath(path),
    },
    {
      title: "Manage script",
      symbol: "terminal",
      onPress: () => review(entry),
    },
    {
      title: "Delete worktree",
      subtitle: isChecking(row) ? "Status is still being checked" : undefined,
      symbol: "trash",
      destructive: true,
      disabled: !editable || isChecking(row),
      onPress: () => remove(row),
    },
  ];
}

export const prStates = {
  open: "Open",
  closed: "Closed",
  merged: "Merged",
} as const;

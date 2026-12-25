import { useMemo, useSyncExternalStore } from "react";
import { worktreePrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import { buildTaskMergeRollups } from "@/lib/worktree/task-merge-rollup";
import { Dot } from "../../../parts";
import { Group, Note, Page, Row } from "../../controls";
import {
  copyPath,
  openLink,
  openTask,
  prStates,
  useDeleting,
  useWorktreeActions,
  type HostWorktrees,
} from "./actions";
import { branchLabel, isChecking, rowsOf, type WorktreeRow } from "./model";
import { stateDetail, stateLabel, useAgo } from "./parts";
import {
  factsOf,
  prTones,
  submoduleLabel,
  tasksOf,
  unmergedSubmodules,
  type Submodule,
} from "./row";
import { useTaskTitles } from "./titles";

/** Everything known about one worktree, and what can be done with it. */
export function WorktreePage({
  worktrees,
  path,
}: {
  worktrees: HostWorktrees;
  path: string;
}) {
  const { source } = worktrees;
  const { entries, overlays } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  );
  const rows = useMemo(() => rowsOf(entries, overlays), [entries, overlays]);
  const row = rows.find((other) => other.path === path);
  if (row === undefined)
    return (
      <Page>
        <Note>This worktree is no longer on this host.</Note>
      </Page>
    );
  return <Details worktrees={worktrees} row={row} rows={rows} />;
}

function Details({
  worktrees,
  row,
  rows,
}: {
  worktrees: HostWorktrees;
  row: WorktreeRow;
  rows: readonly WorktreeRow[];
}) {
  const { remote, editable, source } = worktrees;
  const actions = useWorktreeActions(worktrees);
  const deleting = useDeleting(remote).has(row.path);
  const { entry, known, path } = row;
  const shown = known ?? entry;
  const entries = useMemo(() => rows.map((other) => other.entry), [rows]);
  const titles = useTaskTitles(remote, entries);
  const rollups = useMemo(() => buildTaskMergeRollups(entries), [entries]);
  const tasks = tasksOf(row, titles, rollups);
  const pulls = shown.resolvedAt === null ? [] : worktreePrReferences([shown]);
  const submodules = shown.resolvedAt === null ? [] : unmergedSubmodules(shown);
  const facts = factsOf(row);
  const checking = isChecking(row);
  return (
    <Page refresh={source.refresh}>
      <Group>
        <Row label={branchLabel(entry)} detail={entry.repoLabel} />
        <Row label={stateLabel(row)} detail={stateDetail(row)} />
        {facts.length > 0 && <Row label={facts} />}
        {entry.resolvedAt !== null && entry.lastActivityAt !== null && (
          <When label="Last active" at={entry.lastActivityAt} />
        )}
        {entry.createdAt !== null && (
          <When label="Created" at={entry.createdAt} />
        )}
      </Group>
      {pulls.length > 0 && (
        <Group title="Pull requests">
          {pulls.map((pull) => (
            <Row
              key={pull.key}
              label={pull.label}
              value={prStates[pull.state]}
              onPress={() => openLink(pull.url)}
            >
              <Dot tone={prTones[pull.state]} />
            </Row>
          ))}
        </Group>
      )}
      {submodules.length > 0 && (
        <Group title="Submodules">
          {submodules.map((submodule) => (
            <Row
              key={`${submoduleLabel(submodule)}:${submodule.branch}`}
              label={submoduleLabel(submodule)}
              detail={submoduleDetail(submodule)}
            />
          ))}
        </Group>
      )}
      <Group title="Tasks">
        {tasks.length === 0 && <Row label="Not used by any Task" />}
        {tasks.map(({ id, title, merged }) =>
          title === null ? (
            <Row key={id} label="Owner unresolved" />
          ) : (
            <Row
              key={id}
              label={title}
              detail={merged ?? undefined}
              onPress={() => openTask(id, title)}
            />
          ),
        )}
      </Group>
      <Group footer={path}>
        <Row label="Copy path" chevron={false} onPress={() => copyPath(path)} />
        <Row label="Manage script" onPress={() => actions.review(entry)} />
      </Group>
      <Group>
        <Row
          label="Delete worktree"
          detail={checking ? "Status is still being checked" : undefined}
          destructive
          busy={deleting}
          disabled={!editable || checking || deleting}
          onPress={() => actions.remove(row)}
        />
      </Group>
    </Page>
  );
}

function When({ label, at }: { label: string; at: number }) {
  return <Row label={label} value={useAgo(at)} />;
}

function submoduleDetail(submodule: Submodule): string {
  const {
    repoIdentifier,
    unmergedCommitSubjects: subjects,
    unmergedCommitCount: count,
  } = submodule;
  const lead = `This submodule branch has commits that never landed on ${repoIdentifier.repo}'s main branch. Deleting the worktree deletes the branch and these commits with it`;
  if (subjects === null) return `${lead}.`;
  const more = (count ?? 0) - subjects.length;
  return [
    `${lead}:`,
    ...subjects.map((subject) => `• ${subject}`),
    ...(more > 0 ? [`…and ${more} more`] : []),
  ].join("\n");
}

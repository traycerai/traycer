import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { SearchField } from "../../../parts";
import {
  Choice,
  Group,
  Note,
  Pending,
  Row,
  rpc,
  useReading,
  type Remote,
} from "../../controls";
import { CleanupValue } from "./cleanup";
import { listingOf } from "./listing";
import { branchLabel, plural, rowsOf, type WorktreeRow } from "./model";
import { StatePill } from "./parts";
import { sampleListing } from "./sample";

const filters = ["all", "in-use", "free", "changed"] as const;
type Filter = (typeof filters)[number];
const filterLabels: Readonly<Record<Filter, string>> = {
  all: "All",
  "in-use": "In use",
  free: "Not in use",
  changed: "With changes",
};

const sorts = ["repository", "branch"] as const;
type Sort = (typeof sorts)[number];
const sortLabels: Readonly<Record<Sort, string>> = {
  repository: "Repository",
  branch: "Branch",
};

function passes({ entry }: WorktreeRow, filter: Filter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "in-use":
      return entry.inUse;
    case "free":
      return !entry.inUse;
    case "changed":
      return entry.uncommittedCount > 0;
  }
}

/** One task's worktrees on the connected computer. */
export function Worktrees({
  remote,
  taskId,
}: {
  remote: Remote | null;
  taskId: string;
}) {
  const source = remote === null ? sampleListing : listingOf(remote);
  const { entries, overlays, problem } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  );
  const bindings = useReading(
    `worktrees:${remote?.hostId ?? ""}:${taskId}`,
    remote === null
      ? null
      : async () => {
          const { rows } = await rpc(remote, "worktree.listBindingsForEpic", {
            epicId: taskId,
            purpose: "directory",
          });
          return new Set(
            rows.flatMap((row) =>
              row.hostId === remote.hostId && row.worktreePath
                ? [row.worktreePath]
                : [],
            ),
          );
        },
  );
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("repository");
  const [opened, setOpened] = useState<string | null>(null);
  const paths = bindings.data;
  const own = useMemo(
    () =>
      rowsOf(entries, overlays).filter(
        (row) => remote === null || paths?.has(row.path),
      ),
    [entries, overlays, paths, remote],
  );
  useEffect(() => {
    if (paths !== null) source.show([...paths]);
  }, [source, paths]);

  const needle = search.trim().toLowerCase();
  const nameOf = ({ entry }: WorktreeRow) =>
    sort === "branch" ? branchLabel(entry) : entry.repoLabel;
  const shown = own
    .filter(
      (row) =>
        passes(row, filter) &&
        `${row.entry.repoLabel}\n${branchLabel(row.entry)}\n${row.path}`
          .toLowerCase()
          .includes(needle),
    )
    .toSorted((left, right) => nameOf(left).localeCompare(nameOf(right)));
  const waiting =
    remote !== null && (paths === null || (paths.size > 0 && entries === null));

  return (
    <View style={{ gap: 20 }}>
      <Group>
        <CleanupValue remote={remote} onPress={undefined} />
      </Group>
      <SearchField
        value={search}
        onChange={setSearch}
        placeholder="Search worktrees"
      />
      <Group>
        <Choice
          label="Filter"
          options={filters}
          value={filter}
          display={(option) => filterLabels[option]}
          onChange={setFilter}
        />
        <Choice
          label="Sort"
          options={sorts}
          value={sort}
          display={(option) => sortLabels[option]}
          onChange={setSort}
        />
      </Group>
      {waiting ? (
        <Pending
          label="worktrees"
          reading={{
            failed: bindings.failed || problem !== null,
            refresh: async () => {
              source.retry();
              await bindings.refresh();
            },
          }}
        />
      ) : own.length === 0 ? (
        <Note>No worktrees found.</Note>
      ) : (
        <Group title={plural(shown.length, "worktree")}>
          {shown.map((row) => (
            <Row
              key={row.path}
              label={branchLabel(row.entry)}
              detail={[
                row.entry.repoLabel,
                row.entry.inUse ? "In use" : null,
                row.entry.uncommittedCount > 0
                  ? plural(row.entry.uncommittedCount, "change")
                  : null,
                opened === row.path ? row.path : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              chevron={false}
              onPress={() => setOpened(opened === row.path ? null : row.path)}
            >
              <StatePill row={row} />
            </Row>
          ))}
          {shown.length === 0 && <Row label="No worktrees match." />}
        </Group>
      )}
    </View>
  );
}

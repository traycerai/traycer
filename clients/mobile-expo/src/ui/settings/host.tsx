import type { WorktreeListAllForHostResponseV17 } from "@traycer/protocol/host/worktree-schemas";
import { useState } from "react";
import { View } from "react-native";
import { Search } from "../parts";
import { Preference } from "./application";
import {
  Group,
  Note,
  Picker,
  Read,
  Row,
  Toggle,
  rpc,
  useSave,
  type Remote,
} from "./controls";

interface Worktree {
  repoLabel: string;
  branch: string | null;
  worktreePath: string;
  inUse: boolean;
  uncommittedCount: number;
}

export function Worktrees({
  remote,
  taskId,
}: {
  remote: Remote | null;
  taskId?: string;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const [sort, setSort] = useState("Repository");
  const [details, setDetails] = useState<string | null>(null);
  return (
    <>
      {remote === null ? (
        <Group>
          {taskId ? (
            <Row label="Automatic cleanup on this host" detail="Off" />
          ) : (
            <Preference label="Automatic cleanup" />
          )}
        </Group>
      ) : (
        <Read
          load={() => rpc(remote, "worktree.getAutoCleanupPolicy", {})}
          label="cleanup policy"
        >
          {(policy) => (
            <Group>
              <Row
                label={
                  taskId
                    ? "Automatic cleanup on this host"
                    : "Automatic cleanup"
                }
                detail={
                  policy.enabled
                    ? `After ${policy.inactivityDays} days of inactivity`
                    : "Off"
                }
              />
            </Group>
          )}
        </Read>
      )}
      <Search
        placeholder="Search worktrees"
        value={search}
        change={setSearch}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Picker
          label="Filter"
          options={["All", "In use", "Not in use", "With changes"]}
          value={filter}
          onChange={setFilter}
        />
        <Picker
          label="Sort"
          options={["Repository", "Branch"]}
          value={sort}
          onChange={setSort}
        />
      </View>
      <Read
        label="worktrees"
        load={async (): Promise<Worktree[]> => {
          if (remote === null)
            return [
              {
                repoLabel: "Mobile app",
                branch: "feature/settings",
                worktreePath: "mobile-app/settings",
                inUse: true,
                uncommittedCount: 2,
              },
              {
                repoLabel: "Website",
                branch: "landing-page",
                worktreePath: "website/landing-page",
                inUse: false,
                uncommittedCount: 0,
              },
            ];
          const paths = taskId
            ? new Set(
                (
                  await rpc(remote, "worktree.listBindingsForEpic", {
                    epicId: taskId,
                    purpose: "directory",
                  })
                ).rows
                  .filter(
                    (row) => row.hostId === remote.hostId && row.worktreePath,
                  )
                  .map((row) => row.worktreePath),
              )
            : null;
          if (paths?.size === 0) return [];
          const entries: Worktree[] = [];
          let cursor: string | null = null;
          do {
            const page: WorktreeListAllForHostResponseV17 = await rpc(
              remote,
              "worktree.listAllForHost",
              {
                cursor,
                limit: 100,
                includeActivity: false,
                activityPaths: null,
                forceRefresh: false,
              },
            );
            entries.push(
              ...page.worktrees.filter(
                (row) => !paths || paths.has(row.worktreePath),
              ),
            );
            cursor = page.nextCursor;
          } while (cursor !== null && !remote.signal.aborted);
          return entries;
        }}
      >
        {(items, refresh) => {
          const visible = items
            .filter(
              (item) =>
                (filter === "All" ||
                  (filter === "With changes"
                    ? item.uncommittedCount > 0
                    : item.inUse === (filter === "In use"))) &&
                [item.repoLabel, item.branch, item.worktreePath]
                  .join(" ")
                  .toLowerCase()
                  .includes(search.trim().toLowerCase()),
            )
            .sort((a, b) =>
              sort === "Branch"
                ? (a.branch ?? "").localeCompare(b.branch ?? "")
                : a.repoLabel.localeCompare(b.repoLabel),
            );
          return (
            <Group>
              <Row
                label={visible.length + " worktrees"}
                icon="refresh-cw"
                onPress={refresh}
              />
              {visible.map((item) => (
                <Row
                  key={item.worktreePath}
                  icon="git-branch"
                  label={item.branch ?? item.repoLabel}
                  detail={[
                    item.repoLabel,
                    item.inUse ? "In use" : null,
                    item.uncommittedCount
                      ? item.uncommittedCount + " changes"
                      : null,
                    details === item.worktreePath ? item.worktreePath : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() =>
                    setDetails(
                      details === item.worktreePath ? null : item.worktreePath,
                    )
                  }
                />
              ))}
            </Group>
          );
        }}
      </Read>
    </>
  );
}

const levels = ["trace", "debug", "info", "warn", "error"] as const;
function Diagnostics({ remote }: { remote: Remote | null }) {
  const { save, saving } = useSave();
  const [log, setLog] = useState<"host" | "cli" | null>(null);
  return (
    <>
      <Group title="Log detail">
        {remote === null ? (
          <>
            <Preference
              label="CLI log level"
              options={["info", "trace", "debug", "warn", "error"]}
            />
            <Preference
              label="Host log level"
              options={["info", "trace", "debug", "warn", "error"]}
            />
          </>
        ) : (
          <Read
            label="log levels"
            load={() => rpc(remote, "config.logLevels.get", {})}
          >
            {(data, refresh) => (
              <View pointerEvents={saving ? "none" : "auto"}>
                {(["cli", "host"] as const).map((scope) => {
                  const label =
                    (scope === "cli" ? "CLI" : "Host") + " log level";
                  return (
                    <Row label={label} key={scope}>
                      <Picker
                        label={label}
                        options={levels}
                        value={
                          scope === "cli" ? data.cliLogLevel : data.hostLogLevel
                        }
                        onChange={(level) =>
                          void save(
                            () =>
                              rpc(remote, "config.logLevels.set", {
                                scope,
                                level,
                              }),
                            refresh,
                          )
                        }
                      />
                    </Row>
                  );
                })}
              </View>
            )}
          </Read>
        )}
      </Group>
      <Group title="Logs">
        {remote === null ? (
          <>
            <Row label="Host log" detail="No entries yet." />
            <Row label="CLI log" detail="No entries yet." />
          </>
        ) : (
          <Read
            label="logs"
            load={() => rpc(remote, "diagnostics.logs.list", {})}
          >
            {({ logs }) =>
              logs.map((entry) => (
                <View key={entry.target}>
                  <Row
                    label={entry.label}
                    detail={entry.path}
                    icon="file-text"
                    onPress={() =>
                      setLog(log === entry.target ? null : entry.target)
                    }
                  />
                  {log === entry.target && (
                    <Read
                      label="log entries"
                      load={() =>
                        rpc(remote, "diagnostics.logs.tail", {
                          target: entry.target,
                          tailLines: 50,
                        })
                      }
                    >
                      {(result, refresh) => (
                        <View style={{ padding: 14 }}>
                          <Note>
                            {result.status === "available"
                              ? result.lines.join("\n") || "No entries yet."
                              : "Log unavailable."}
                          </Note>
                          <Row
                            icon="refresh-cw"
                            label="Refresh"
                            onPress={refresh}
                          />
                        </View>
                      )}
                    </Read>
                  )}
                </View>
              ))
            }
          </Read>
        )}
      </Group>
    </>
  );
}

function Overview({
  area,
  remote,
  name,
}: {
  area: string;
  remote: Remote | null;
  name: string;
}) {
  const { save, saving } = useSave();
  const [preview, setPreview] = useState(false);
  switch (area) {
    case "Installation":
      return (
        <>
          <Group title="About this host">
            {remote === null ? (
              <Row label={name} detail="Computer" icon="monitor" />
            ) : (
              <Read
                label="host identity"
                load={() => rpc(remote, "host.identity.get", {})}
              >
                {(identity) => (
                  <Row
                    label={identity.effectiveName}
                    detail={identity.customName ? identity.systemName : null}
                    icon="monitor"
                  />
                )}
              </Read>
            )}
            {remote === null ? (
              <Row label="Environment" detail="Personal" />
            ) : (
              <Read
                label="environment"
                load={() => rpc(remote, "environment.status", {})}
              >
                {({ principal, reachability }) => (
                  <Row
                    label="Environment"
                    detail={`${principal === null ? name : principal.kind === "team" ? principal.teamName : "Personal"} · ${reachability}`}
                  />
                )}
              </Read>
            )}
          </Group>
          <Group title="Installation">
            {remote === null ? (
              <>
                <Row label="Install record" detail="Sample computer" />
                <Row label="OS service" detail="Running" />
              </>
            ) : (
              <>
                <Read
                  label="installation"
                  load={() => rpc(remote, "host.getInstallationInfo", {})}
                >
                  {(result) =>
                    result.status === "managed" ? (
                      <>
                        <Row
                          label="Install record"
                          detail={`${result.installRecord.version} · ${result.installRecord.platform} · ${result.installRecord.arch}`}
                        />
                        <Row
                          label="Installed"
                          detail={new Date(
                            result.installRecord.installedAt,
                          ).toLocaleDateString()}
                        />
                      </>
                    ) : (
                      <Row label="Install record" detail="Unmanaged" />
                    )
                  }
                </Read>
                <Read
                  label="OS service"
                  load={() => rpc(remote, "host.service.status", {})}
                >
                  {(result) => (
                    <Row
                      label="OS service"
                      detail={
                        result.outcome === "ok" ? result.state : "Unavailable"
                      }
                    />
                  )}
                </Read>
              </>
            )}
          </Group>
        </>
      );
    case "Updates":
      return (
        <Group title="Updates">
          <Toggle
            label="Include pre-releases"
            value={preview}
            onChange={setPreview}
          />
          {remote === null ? (
            <Row label="Sample computer" detail="No updates available." />
          ) : (
            <Read
              key={String(preview)}
              label="updates"
              load={() =>
                rpc(remote, "host.update.check", {
                  includePreReleases: preview,
                })
              }
            >
              {(result, refresh) => (
                <>
                  <Row
                    label={
                      result.outcome === "ok"
                        ? "Latest version · " + result.manifest.latest
                        : "Couldn’t check for updates."
                    }
                    icon="refresh-cw"
                    onPress={refresh}
                  />
                  {result.outcome === "ok" &&
                    result.manifest.versions
                      .filter((v) => !v.yanked)
                      .slice(0, 10)
                      .map((v) => (
                        <Row
                          key={v.version}
                          label={v.version}
                          detail={new Date(v.releasedAt).toLocaleDateString()}
                        />
                      ))}
                </>
              )}
            </Read>
          )}
        </Group>
      );
    case "Data":
      return (
        <>
          <Group title="Version history">
            {remote === null ? (
              <>
                <Preference label="Capture versions" checked />
                <Preference
                  label="Retention"
                  options={["30 days", "90 days", "Forever"]}
                />
              </>
            ) : (
              <Read
                label="version history"
                load={() => rpc(remote, "epic.artifactVersionSettings.get", {})}
              >
                {({ settings }, refresh) => (
                  <View pointerEvents={saving ? "none" : "auto"}>
                    <Toggle
                      label="Capture versions"
                      value={settings.enabled}
                      onChange={(enabled) =>
                        void save(
                          () =>
                            rpc(
                              remote,
                              "epic.artifactVersionSettings.setEnabled",
                              { enabled },
                            ),
                          refresh,
                        )
                      }
                    />
                    <Row
                      label="Retention"
                      detail={settings.retentionDays + " days"}
                    />
                  </View>
                )}
              </Read>
            )}
          </Group>
          <Group title="File edit snapshots">
            {remote === null ? (
              <Row label="File edit snapshots" detail="12 MB" />
            ) : (
              <Read
                label="file edit snapshots"
                load={() => rpc(remote, "snapshots.getLocalStorageSize", {})}
              >
                {(data) => (
                  <Row
                    label="File edit snapshots"
                    detail={(data.bytes / 1048576).toFixed(1) + " MB"}
                  />
                )}
              </Read>
            )}
          </Group>
          <Group title="Import & migration">
            <Row
              label="Import your work"
              detail="Open Traycer on your computer."
            />
          </Group>
        </>
      );
    case "Ports":
      return (
        <Read
          label="ports"
          load={async () =>
            remote === null
              ? { owned: [], held: [] }
              : rpc(remote, "portForward.listForHost", {})
          }
        >
          {({ owned, held }) => (
            <>
              <Group title="Forwards on this host">
                {owned.length ? (
                  owned.map((f) => (
                    <Row
                      key={f.forwardId}
                      label={f.description || "Forward"}
                      detail={`${f.listen.boundPort ?? f.listen.requestedPort} → ${f.target.port}`}
                    />
                  ))
                ) : (
                  <Row label="No forwards on this host." />
                )}
              </Group>
              <Group title="Ports other hosts hold here">
                {held.length ? (
                  held.map((f) => (
                    <Row
                      key={f.leaseId}
                      label={f.description || "Port"}
                      detail={String(f.port)}
                    />
                  ))
                ) : (
                  <Row label="No ports held." />
                )}
              </Group>
            </>
          )}
        </Read>
      );
    default:
      return (
        <>
          <Group title="Mobile simulators">
            {remote === null ? (
              <Preference label="Use mobile simulators" checked />
            ) : (
              <Read
                label="mobile simulators"
                load={() => rpc(remote, "config.simulator.get", {})}
              >
                {(settings, refresh) => (
                  <View pointerEvents={saving ? "none" : "auto"}>
                    <Toggle
                      label="Use mobile simulators"
                      value={settings.enabled}
                      onChange={(enabled) =>
                        void save(
                          () =>
                            rpc(remote, "config.simulator.set", { enabled }),
                          refresh,
                        )
                      }
                    />
                    {settings.idleMinutes !== undefined && (
                      <Row
                        label="Power off when idle"
                        detail={settings.idleMinutes + " min"}
                      />
                    )}
                  </View>
                )}
              </Read>
            )}
          </Group>
          <Group title="Running now">
            {remote === null ? (
              <Row label="No running simulators." />
            ) : (
              <Read
                label="running simulators"
                load={() => rpc(remote, "simulator.instances", {})}
              >
                {({ instances }) =>
                  instances.length ? (
                    instances.map((i) => (
                      <Row
                        key={i.simulatorId}
                        label={i.name}
                        detail={i.platform + " · " + i.version}
                      />
                    ))
                  ) : (
                    <Row label="No running simulators." />
                  )
                }
              </Read>
            )}
          </Group>
        </>
      );
  }
}

export function HostPanel({
  section,
  remote,
  area,
  name,
  onSwitch,
}: {
  section: "Overview" | "Worktrees" | "Diagnostics";
  remote: Remote | null;
  area: string;
  name: string;
  onSwitch: () => void;
}) {
  if (section === "Worktrees") return <Worktrees remote={remote} />;
  if (section === "Diagnostics") return <Diagnostics remote={remote} />;
  return (
    <>
      <Overview area={area} remote={remote} name={name} />
      <Row label="Switch computer" icon="monitor" onPress={onSwitch} />
    </>
  );
}

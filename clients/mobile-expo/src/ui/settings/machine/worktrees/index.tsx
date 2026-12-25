import { useEffect } from "react";
import { useWorktreeCleanupViewStore } from "@/stores/settings/worktree-cleanup-view-store";
import { Group, Note, Page, Pending } from "../../controls";
import { useBarButtons, useSettings } from "../../frame";
import { HostGate, useConnection, type HostTarget } from "../access";
import { mayEdit } from "../shell/values";
import type { HostWorktrees } from "./actions";
import { AgentRulesRow, CleanupRow } from "./cleanup";
import { CleanupHistory, RunPage } from "./history";
import { HostGroup, HostRow, useHostChoice, type HostChoice } from "./hosts";
import { WorktreesList } from "./list";
import { listingOf } from "./listing";
import { sampleListing } from "./sample";
import { useKeptSearch } from "./search";

export { Worktrees } from "./task";

export function WorktreesPanel() {
  const { environments, remote, hostName } = useSettings();
  const choice = useHostChoice();
  const connection = useConnection(choice.target);
  const search = useKeptSearch();
  const { selected } = environments;
  const editable = selected !== null && mayEdit(selected);
  const { target } = choice;
  if (selected === null)
    return (
      <Page>
        <Pending
          label="worktrees"
          reading={{
            failed: environments.state === "failed",
            refresh: async () => environments.retry(),
          }}
        />
      </Page>
    );
  if (remote === null || target === null)
    return (
      <HostList
        worktrees={{
          source: sampleListing,
          remote: null,
          name: hostName,
          editable,
        }}
        choice={choice}
        search={search}
      />
    );
  if (connection?.phase !== "ready")
    return <Unavailable target={target} choice={choice} />;
  return (
    <HostList
      key={target.hostId}
      worktrees={{
        source: listingOf(connection.remote),
        remote: connection.remote,
        name: target.name,
        editable,
      }}
      choice={choice}
      search={search}
    />
  );
}

function HostList({
  worktrees,
  choice,
  search,
}: {
  worktrees: HostWorktrees;
  choice: HostChoice;
  search: string;
}) {
  const { push } = useSettings();
  const { remote, name, editable } = worktrees;
  // A notification about a cleanup asks for the history, and may name the run.
  useEffect(() => {
    const { view, focusedRunId, closeHistory } =
      useWorktreeCleanupViewStore.getState();
    if (view !== "cleanupHistory") return;
    closeHistory();
    push({
      title: "Automatic cleanup history",
      body: <CleanupHistory remote={remote} name={name} />,
    });
    if (focusedRunId !== null)
      push({
        title: "Cleanup run",
        body: <RunPage remote={remote} name={name} runId={focusedRunId} />,
      });
  }, [push, remote, name]);
  return (
    <WorktreesList
      worktrees={worktrees}
      search={search}
      header={
        <Group footer={`Worktrees Traycer created on ${name}.`}>
          <HostRow choice={choice} />
          <CleanupRow remote={remote} name={name} editable={editable} />
          <AgentRulesRow remote={remote} name={name} editable={editable} />
        </Group>
      }
    />
  );
}

function Unavailable({
  target,
  choice,
}: {
  target: HostTarget;
  choice: HostChoice;
}) {
  useBarButtons("right", []);
  return (
    <Page refresh={choice.refresh}>
      <HostGroup choice={choice} />
      <HostGate target={target}>{() => null}</HostGate>
      {target.away && (
        <Note>
          {`Automatic cleanup settings are unavailable while ${target.name} is offline. Cleanup runs on that host, so it resumes on its own when the host is running again.`}
        </Note>
      )}
    </Page>
  );
}

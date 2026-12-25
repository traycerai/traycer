import { useCallback, useEffect, useMemo, useState } from "react";
import {
  buildSweepHostPickerRows,
  sweepHostChoice,
  sweepHostCountLabel,
} from "@/components/epics/sweep-host-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { AppText } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { useHostList } from "../live";
import { answersNow, usable } from "../place/destinations";
import { HostList } from "../place/HostList";
import { Confirm } from "../sheets";
import { ownerOf } from "../writes";
import { ownedPaths } from "./candidates";

/** Picks the computer whose worktrees to clean up. A pushed screen. */
export function SweepHosts({
  computer,
  taskIds,
  hostId,
  clearsSelection,
  choose,
}: {
  computer: ComputerClient;
  taskIds: readonly string[];
  hostId: string | null;
  /** Ticks the person changed are lost with the computer they are on. */
  clearsSelection: boolean;
  choose: (host: HostScopeOption) => void;
}) {
  const go = useNavigator();
  const active = useScreenActive();
  const [done, setDone] = useState(false);
  // The question on top closes itself first.
  useEffect(() => {
    if (done && active) go.back();
  }, [done, active, go]);
  const list = useHostList(computer);
  const hosts = useMemo(
    () =>
      buildSweepHostPickerRows({
        hosts: list.hosts,
        defaultHostId: hostId,
      }).map(({ host }) => host),
    [list.hosts, hostId],
  );
  const choiceOf = useCallback(
    (host: HostScopeOption) =>
      sweepHostChoice({ host, isDefault: host.hostId === hostId }, false),
    [hostId],
  );
  const aside = useCallback(
    (host: HostScopeOption) =>
      usable(host) && answersNow(host) ? (
        <WorktreeCount
          computer={computer}
          hostId={host.hostId}
          taskIds={taskIds}
        />
      ) : undefined,
    [computer, taskIds],
  );
  return (
    <HostList
      hosts={hosts}
      choiceOf={choiceOf}
      selected={hostId}
      heading="Sweep worktrees on"
      note={null}
      loading={list.status === "loading"}
      failed={list.status === "failed"}
      retry={() => {
        if (computer.remote !== null) void hostDirectory(computer).refresh();
      }}
      empty="No available computers."
      first={null}
      aside={aside}
      onPick={(host, { name, consequence }) => {
        if (host.hostId === hostId || !clearsSelection) {
          if (host.hostId !== hostId) choose(host);
          go.back();
          return;
        }
        go.present({
          title: "Change host",
          detents: "fit",
          bare: true,
          render: () => (
            <Confirm
              title={`Switch to ${name}?`}
              body={[
                "Changing hosts clears this selection.",
                consequence === null ? null : `${consequence}.`,
              ]
                .filter((line) => line !== null)
                .join(" ")}
              action="Change host"
              destructive={false}
              refused={null}
              failure="Couldn’t change host."
              run={() => {
                choose(host);
                setDone(true);
                return Promise.resolve();
              }}
            />
          ),
        });
      }}
    />
  );
}

/** Nothing until the computer has said that it has some of these worktrees. */
function WorktreeCount({
  computer,
  hostId,
  taskIds,
}: {
  computer: ComputerClient;
  hostId: string;
  taskIds: readonly string[];
}) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let wanted = true;
    void ownerOf(computer, hostId)
      .then(({ remote }) =>
        remote === null || !wanted ? [] : ownedPaths(remote, new Set(taskIds)),
      )
      .then(
        (paths) => {
          if (wanted) setCount(paths.length);
        },
        () => undefined,
      );
    return () => {
      wanted = false;
    };
  }, [computer, hostId, taskIds]);
  const label = sweepHostCountLabel(count);
  return label === null ? null : (
    <AppText kind="footnote" tone="muted">
      {label}
    </AppText>
  );
}

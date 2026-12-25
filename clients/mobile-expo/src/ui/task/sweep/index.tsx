import { useEffect, useMemo, useState } from "react";
import { sweepOpeningHostId } from "@/components/epics/sweep-host-model";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { selectWorktreeCleanupView } from "@/stores/settings/worktree-cleanup-view-store";
import type { ComputerClient } from "../../../client";
import { fleetOf } from "../../settings/machine/fleet";
import { EmptyState, PrimaryButton } from "../../shell/controls";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { Group, SkeletonRows } from "../../shell/rows";
import { useHosts, useTaskLive } from "../live";
import { answersNow, reach, usable } from "../place/destinations";
import { failureText, onOwner, ownerWhile } from "../writes";
import { SweepHosts } from "./SweepHosts";
import { SweepList } from "./SweepList";

/** Shows the worktree cleanup of these tasks over whatever is in front. */
export function openSweep(
  navigator: Navigator,
  computer: ComputerClient,
  taskIds: readonly string[],
): void {
  navigator.present({
    title: "Clean up worktrees",
    detents: "full",
    render: () => <SweepWorktrees computer={computer} taskIds={taskIds} />,
  });
}

/**
 * The worktrees of these tasks, one computer at a time. It opens on the
 * serving computer, or on the only other one the task's agents are on when the
 * serving one has none of its worktrees.
 */
export function SweepWorktrees({
  computer,
  taskIds,
}: {
  computer: ComputerClient;
  taskIds: readonly string[];
}) {
  const go = useNavigator();
  const servingId = computer.remote?.hostId ?? null;
  const { live } = useTaskLive(
    computer,
    taskIds.length === 1 ? taskIds[0] : null,
  );
  const [picked, setPicked] = useState<Picked | null>(null);
  // It moves to another computer by itself once, so a person can come back.
  const [moved, setMoved] = useState(false);
  const hostId = picked?.hostId ?? servingId;
  const all = useHosts(computer);
  const target = useHostComputer(computer, hostId, picked?.asleep ?? null);
  const names = useMemo(
    () =>
      new Map(
        live.rows.flatMap((chat) =>
          chat.title.trim() ? [[`chat:${chat.id}`, chat.title] as const] : [],
        ),
      ),
    [live.rows],
  );
  function countRead(count: number) {
    if (picked !== null || moved) return;
    const other = sweepOpeningHostId({
      hostIds: live.rows.flatMap((chat) =>
        chat.hostId === null ? [] : [chat.hostId],
      ),
      surfaceHostId: servingId,
      surfaceWorktreeCount: count,
    });
    const host = all.find((option) => option.hostId === other);
    if (host === undefined || !usable(host) || !answersNow(host)) return;
    setMoved(true);
    setPicked({ hostId: host.hostId, asleep: null });
  }
  if (computer.remote === null)
    return (
      <EmptyState
        symbol="arrow.triangle.branch"
        title="No worktrees"
        detail="The sample has no computer to clean up."
      />
    );
  const name = all.find((host) => host.hostId === hostId)?.name ?? null;
  const change = (clearsSelection: boolean) =>
    go.push({
      title: "Change host",
      render: () => (
        <SweepHosts
          computer={computer}
          taskIds={taskIds}
          hostId={hostId}
          clearsSelection={clearsSelection}
          choose={(host) => {
            setMoved(true);
            setPicked({
              hostId: host.hostId,
              asleep: isSleepingSandboxPick(host) ? host : null,
            });
          }}
        />
      ),
    });
  if (target.state === "failed")
    return (
      <EmptyState
        symbol="wifi.slash"
        title={`Can’t reach ${name ?? "this computer"}`}
        detail={
          target.reason ??
          "Its worktrees aren’t shown. Pick another host, or try again once it is back."
        }
        action={{ label: "Try again", onPress: target.retry }}
      >
        <PrimaryButton
          kind="secondary"
          label="Choose another host"
          onPress={() => change(false)}
        />
      </EmptyState>
    );
  const remote = target.state === "ready" ? target.computer.remote : null;
  if (remote === null)
    return (
      <Group footer={target.state === "reaching" ? target.doing : undefined}>
        <SkeletonRows count={4} />
      </Group>
    );
  return (
    <SweepList
      key={hostId}
      remote={remote}
      taskIds={taskIds}
      names={names}
      host={{
        name,
        change: all.some((host) => host.hostId !== hostId) ? change : null,
      }}
      countRead={countRead}
      keepConnected={(work) =>
        void onOwner(computer, hostId, () => work).catch(() => undefined)
      }
      reopen={() => openSweep(go, computer, taskIds)}
      setUpCleanup={() => {
        fleetOf(computer).viewed.set(hostId);
        selectWorktreeCleanupView("settings", null);
        go.back();
        go.openSettings("worktrees");
      }}
    />
  );
}

interface Picked {
  readonly hostId: string;
  /** The sandbox to wake on the way there, as it was when it was chosen. */
  readonly asleep: HostScopeOption | null;
}

type Target =
  | { readonly state: "reaching"; readonly doing: string | undefined }
  | { readonly state: "ready"; readonly computer: ComputerClient }
  | {
      readonly state: "failed";
      /** Why a sandbox did not wake. */
      readonly reason: string | null;
      readonly retry: () => void;
    };

type Found =
  | { readonly computer: ComputerClient }
  | { readonly reason: string | null };

function useHostComputer(
  computer: ComputerClient,
  hostId: string | null,
  asleep: HostScopeOption | null,
): Target {
  const serving = hostId === null || hostId === computer.remote?.hostId;
  const [attempt, setAttempt] = useState(0);
  const [doing, setDoing] = useState<string | undefined>(undefined);
  const [found, setFound] = useState<{
    readonly hostId: string;
    readonly answer: Found;
  } | null>(null);
  useEffect(() => {
    if (serving) return;
    const controller = new AbortController();
    const { signal } = controller;
    const settle = (answer: Found) => {
      if (signal.aborted) return;
      setDoing(undefined);
      setFound({ hostId, answer });
    };
    const reached =
      asleep === null
        ? ownerWhile(computer, hostId, signal)
        : reach(computer, asleep, signal, (label) => {
            if (!signal.aborted) setDoing(label);
          });
    reached.then(
      (client) => settle({ computer: client }),
      (error: unknown) =>
        settle({
          reason:
            asleep === null
              ? null
              : failureText(error, "Couldn’t start this sandbox."),
        }),
    );
    return () => controller.abort();
  }, [computer, hostId, asleep, serving, attempt]);
  if (serving) return { state: "ready", computer };
  if (found?.hostId !== hostId) return { state: "reaching", doing };
  if ("computer" in found.answer)
    return { state: "ready", computer: found.answer.computer };
  return {
    state: "failed",
    reason: found.answer.reason,
    retry: () => {
      setFound(null);
      setAttempt((count) => count + 1);
    },
  };
}

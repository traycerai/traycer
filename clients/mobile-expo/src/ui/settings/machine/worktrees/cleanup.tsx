import { useEffect, useState } from "react";
import type { WorktreeAutoCleanupPolicyState } from "@traycer/protocol/host/worktree-auto-cleanup-schemas";
import {
  AUTO_CLEANUP_PAUSED_COPY,
  AUTO_CLEANUP_SCOPE_COPY,
} from "@/components/settings/panels/worktree-auto-cleanup-copy";
import {
  formatResetCountdown,
  relativeTimeInSentence,
  useSampledNow,
} from "@/lib/relative-time";
import { toast } from "../../../parts";
import {
  Choice,
  Group,
  Note,
  Page,
  Pending,
  Row,
  Toggle,
  type Remote,
} from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { InactiveDays } from "./days";
import { CleanupHistory } from "./history";
import {
  answers,
  policiesOf,
  saveAgents,
  saveCleanup,
  type CleanupChange,
} from "./policies";

const MINUTE = 60_000;

function atSentenceStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function answersRules(remote: Remote | null, minor: number): boolean {
  return (
    answers(remote, "config.worktrees.get", minor) &&
    answers(remote, "config.worktrees.set", minor)
  );
}

function hasCleanup(remote: Remote | null): boolean {
  return (
    answers(remote, "worktree.getAutoCleanupPolicy", 0) &&
    answers(remote, "worktree.setAutoCleanupPolicy", 0)
  );
}

/** Opens automatic cleanup, and says whether it is on. */
export function CleanupRow({
  remote,
  name,
  editable,
}: {
  remote: Remote | null;
  name: string;
  editable: boolean;
}) {
  const { push } = useSettings();
  if (!hasCleanup(remote))
    return (
      <Row
        label="Automatic cleanup"
        detail={`${atSentenceStart(name)} is running a version without automatic cleanup. Update the host to turn it on — nothing is scheduled from here.`}
        disabled
      />
    );
  return (
    <CleanupValue
      remote={remote}
      onPress={() =>
        push({
          title: "Automatic cleanup",
          body: <CleanupPage remote={remote} name={name} editable={editable} />,
        })
      }
    />
  );
}

/** Read where the policy only shows, as in a task's worktrees. */
export function CleanupValue({
  remote,
  onPress,
}: {
  remote: Remote | null;
  onPress: (() => void) | undefined;
}) {
  const { data } = useCell(policiesOf(remote).cleanup);
  return (
    <Row
      label="Automatic cleanup"
      value={
        data === null
          ? undefined
          : data.enabled
            ? `On · ${data.inactivityDays}d`
            : "Off"
      }
      onPress={onPress}
    />
  );
}

function CleanupPage({
  remote,
  name,
  editable,
}: {
  remote: Remote | null;
  name: string;
  editable: boolean;
}) {
  const { push } = useSettings();
  const reading = useCell(policiesOf(remote).cleanup);
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const { data: policy } = reading;
  if (policy === null)
    return (
      <Page>
        <Pending label="automatic cleanup settings" reading={reading} />
      </Page>
    );
  const disabled = saving || !editable;
  const { enabled, scope } = policy;
  const scoped = answers(remote, "worktree.setAutoCleanupPolicy", 1);

  async function save(change: CleanupChange) {
    if (policy === null || disabled) return;
    setSaving(true);
    setChanged(false);
    const outcome = await saveCleanup(remote, policy, change);
    setSaving(false);
    setChanged(outcome === "changed");
    if (outcome === "failed")
      toast({ message: "Couldn't save automatic cleanup.", tone: "error" });
  }

  return (
    <Page refresh={reading.refresh}>
      <Group footer={enabled ? <Schedule policy={policy} /> : undefined}>
        <Toggle
          label="Automatic cleanup"
          detail={enabled ? undefined : "Nothing is deleted automatically."}
          value={enabled}
          disabled={disabled}
          onChange={(next) => void save({ enabled: next })}
        />
      </Group>
      {policy.pausedReason !== null && (
        <Note>{AUTO_CLEANUP_PAUSED_COPY[policy.pausedReason]}</Note>
      )}
      {changed && (
        <Note>
          Automatic cleanup was changed somewhere else. The current setting is
          shown above — apply your change again if you still want it.
        </Note>
      )}
      {enabled && (
        <Group footer={AUTO_CLEANUP_SCOPE_COPY[scope]}>
          <InactiveDays
            key={policy.inactivityDays}
            days={policy.inactivityDays}
            bounds={policy.bounds}
            anyTime={false}
            disabled={disabled}
            onCommit={(days) => {
              if (days !== null) void save({ inactivityDays: days });
            }}
          />
          {scoped && (
            <Toggle
              label="Include worktrees not proven landed"
              detail="Their branches and commits stay in the repository."
              value={scope !== "proven"}
              disabled={disabled}
              onChange={(next) =>
                void save({ scope: next ? "unproven" : "proven" })
              }
            />
          )}
          {scoped && scope !== "proven" && (
            <Toggle
              label="Even if work is lost"
              detail="Also deletes uncommitted changes, detached HEADs, and commits that exist only in a submodule."
              value={scope === "everything"}
              disabled={disabled}
              onChange={(next) =>
                void save({ scope: next ? "everything" : "unproven" })
              }
            />
          )}
        </Group>
      )}
      {enabled && (
        <Group>
          <Row
            label="History"
            onPress={() =>
              push({
                title: "Automatic cleanup history",
                body: <CleanupHistory remote={remote} name={name} />,
              })
            }
          />
        </Group>
      )}
    </Page>
  );
}

function Schedule({ policy }: { policy: WorktreeAutoCleanupPolicyState }) {
  const { lastEvaluatedAt: last, nextEvaluationAt: next } = policy;
  const sampled = useSampledNow();
  // The shared clock ticks once a minute, so the last minute has its own timer.
  const [arrived, setArrived] = useState(0);
  useEffect(() => {
    const left = next === null ? 0 : next - Date.now();
    if (next === null || left <= 0 || left >= MINUTE) return;
    const timer = setTimeout(() => setArrived(next), left);
    return () => clearTimeout(timer);
  }, [next, sampled]);
  const now = Math.max(sampled, arrived);
  const checked =
    last === null
      ? "Last checked: not yet"
      : `Last checked ${relativeTimeInSentence(last, now)}`;
  const upcoming =
    next === null
      ? "Next check: paused"
      : next <= now
        ? "next check due now"
        : next - now < MINUTE
          ? "next check in under a minute"
          : `next check in ${formatResetCountdown(next, now)}`;
  return `${checked} · ${upcoming}`;
}

const createPolicies = ["allow", "ask", "never"] as const;
const createLabels = {
  allow: "Allow",
  ask: "Ask first",
  never: "Never",
} as const;
const createDetails = {
  allow: "Agents create worktrees when they need them.",
  ask: "An agent asks you before creating one.",
  never: "Agents keep working in the folder they were given.",
} as const;

const recoveries = ["recover", "stop"] as const;
const recoveryLabels = { recover: "Recover", stop: "Stop" } as const;
const recoveryDetails = {
  recover:
    "When a worktree is gone, the run uses its repository folder. Missing folders are removed from the agent's workspace.",
  stop: "The run is refused until you fix the folder.",
} as const;

/** Opens the rules for agents, and says whether they may make worktrees. */
export function AgentRulesRow({
  remote,
  name,
  editable,
}: {
  remote: Remote | null;
  name: string;
  editable: boolean;
}) {
  const { push } = useSettings();
  const supported = answersRules(remote, 0);
  const { data } = useCell(supported ? policiesOf(remote).agents : null);
  if (!supported)
    return (
      <Row
        label="Agent worktrees"
        detail={`${atSentenceStart(name)} is running a version without the agent worktrees setting. Update the host to choose whether agents may create worktrees.`}
        disabled
      />
    );
  return (
    <Row
      label="Agent worktrees"
      value={data === null ? undefined : createLabels[data.agentCreate]}
      onPress={() =>
        push({
          title: "Agent worktrees",
          body: (
            <AgentRulesPage remote={remote} name={name} editable={editable} />
          ),
        })
      }
    />
  );
}

/** Whether agents make worktrees themselves, and what a missing one does. */
function AgentRulesPage({
  remote,
  name,
  editable,
}: {
  remote: Remote | null;
  name: string;
  editable: boolean;
}) {
  const reading = useCell(policiesOf(remote).agents);
  const [saving, setSaving] = useState(false);
  const { data } = reading;
  if (data === null)
    return (
      <Page>
        <Pending label="agent worktree settings" reading={reading} />
        {reading.failed && (
          <Note>
            Couldn't read this host's setting. Repair Traycer's config.json on
            that computer, or back it up before resetting it, then reopen
            Settings.
          </Note>
        )}
      </Page>
    );
  const recovery = data.recoverMissing ? "recover" : "stop";
  const disabled = saving || !editable;
  async function save(change: Parameters<typeof saveAgents>[1], what: string) {
    setSaving(true);
    const saved = await saveAgents(remote, change);
    setSaving(false);
    if (!saved)
      toast({ message: `Couldn't update the ${what} setting`, tone: "error" });
  }
  return (
    <Page refresh={reading.refresh}>
      <Group
        footer={`Applies to agents running on ${name}, from their next worktree request. Worktrees you create yourself aren't affected.`}
      >
        <Choice
          label="Agent worktrees"
          detail={createDetails[data.agentCreate]}
          options={createPolicies}
          value={data.agentCreate}
          display={(option) => createLabels[option]}
          disabled={disabled}
          onChange={(agentCreate) =>
            void save({ agentCreate }, "agent worktrees")
          }
        />
      </Group>
      {answersRules(remote, 1) && (
        <Group footer={`Applies to runs on ${name}, from the next one.`}>
          <Choice
            label="Missing folders"
            detail={recoveryDetails[recovery]}
            options={recoveries}
            value={recovery}
            display={(option) => recoveryLabels[option]}
            disabled={disabled}
            onChange={(next) =>
              void save(
                { recoverMissing: next === "recover" },
                "missing folders",
              )
            }
          />
        </Group>
      )}
    </Page>
  );
}

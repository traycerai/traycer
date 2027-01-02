import type { SetupAttempt } from "@traycer/protocol/host/environment-schemas";
import type { SandboxSetupSettings } from "@/components/sandbox-setup/sandbox-setup-account";

export interface MacSetupFailure {
  readonly kind: "failed";
  readonly attemptId: string;
  readonly versionId: string;
  readonly savedAt: number;
  readonly endedAt: number;
  readonly canEdit: boolean;
}
export type MacSetupRun =
  | MacSetupFailure
  | { kind: "succeeded"; savedAt: number }
  | { kind: "running"; startedAt: number };

export function currentMacRun(
  settings: SandboxSetupSettings | null | undefined,
  attempts: readonly SetupAttempt[],
): MacSetupRun | null {
  const approved = settings?.approved;
  if (!settings?.setup.enabled || !approved) return null;
  const attempt = attempts.findLast(
    ({ sandboxSetup }) =>
      sandboxSetup?.trigger === "start" || sandboxSetup?.trigger === "approval",
  );
  if (!attempt || attempt.itemRevision !== approved.approvalNumber) return null;
  if (attempt.result === null && attempt.endedAt === null)
    return { kind: "running", startedAt: attempt.startedAt };
  if (attempt.endedAt === null) return null;
  const savedAt = Date.parse(approved.approvedAt);
  if (attempt.result === "succeeded") return { kind: "succeeded", savedAt };
  if (attempt.result !== "failed" && attempt.result !== "timed_out")
    return null;
  return {
    kind: "failed",
    savedAt,
    endedAt: attempt.endedAt,
    attemptId: attempt.attemptId,
    versionId: approved.versionId,
    canEdit: settings.canEdit,
  };
}
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function macSetupTime(at: number, now: number) {
  const date = new Date(at);
  const day = new Date(now);
  const today = day.toDateString() === date.toDateString();
  day.setDate(day.getDate() - 1);
  const yesterday = day.toDateString() === date.toDateString();
  if (today) return "today, " + clock.format(at);
  if (yesterday) return "yesterday, " + clock.format(at);
  const label = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === new Date(now).getFullYear()
      ? {}
      : { year: "numeric" }),
  });
  return label + ", " + clock.format(at);
}
export function macSetupDetail(run: MacSetupRun, now: number) {
  if (run.kind === "running") return null;
  const saved = macSetupTime(run.savedAt, now);
  if (run.kind === "succeeded") return "Has the setup saved " + saved + ".";
  return (
    "The setup saved " +
    saved +
    " failed here at " +
    clock.format(run.endedAt) +
    "."
  );
}

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxBatchEnds,
  sandboxBatchGuardOf,
  sandboxBatchTargetLine,
  sandboxDestroyWordTyped,
  type SandboxBatchTargetLine,
} from "@/components/hosts/sandbox-confirm-model";
import { SandboxRowDot } from "@/components/hosts/sandbox-row-dot";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSandboxBatchConfirmation } from "@/hooks/sandboxes/use-sandbox-batch-confirmation";
import type {
  SandboxBatchOutcome,
  SandboxBatchTarget,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxSessionReport } from "@/hooks/sandboxes/use-sandbox-session-report";
import { cn } from "@/lib/utils";

/**
 * Destroys the ticked sandboxes, any state among them, on one confirmation.
 * It owns the targets it opened on, and how each is destroyed; what runs on
 * them is read for as long as it is open. While anything does, or may, it
 * asks for one word, once.
 */
export function SandboxDestroySelectedDialog(props: {
  readonly targets: readonly SandboxSummary[];
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const [shown] = useState(props.targets);
  const [targets] = useState<readonly SandboxBatchTarget[]>(() =>
    shown.map((sandbox) => ({
      sandboxId: sandbox.id,
      hostId: sandbox.hostId,
      name: sandbox.displayName,
      guard: sandboxBatchGuardOf(sandbox),
    })),
  );
  const { onOpenChange } = props;
  const batch = useSandboxBatchConfirmation(targets, onOpenChange);
  // With none left to name or to try again, the rows say the rest.
  const allGone = targets.every((target) => {
    const kind = batch.results?.get(target.sandboxId)?.outcome.kind;
    return kind === "destroyed" || kind === "destroying";
  });
  useEffect(() => {
    if (allGone) onOpenChange(false);
  }, [allGone, onOpenChange]);
  const listed = useSandboxList(false).data?.sandboxes ?? shown;
  const current = new Map(listed.map((row) => [row.id, row]));
  const [ends, setEnds] = useState<ReadonlyMap<string, number | null>>(
    () =>
      new Map(
        shown.map((sandbox) => [
          sandbox.id,
          sandboxBatchTargetLine(sandbox, sandboxBatchGuardOf(sandbox), {
            kind: "unknown",
          }).ends,
        ]),
      ),
  );
  const onEnds = useCallback((id: string, count: number | null): void => {
    setEnds((previous) => new Map(previous).set(id, count));
  }, []);
  const [typed, setTyped] = useState("");
  const [wordGiven, setWordGiven] = useState(false);
  const inputId = useId();

  const count = targets.length;
  const ending = sandboxBatchEnds(
    batch.pending.map((target) => ends.get(target.sandboxId) ?? null),
  );
  const asksWord = ending !== null && !wordGiven;
  const blocked =
    batch.refused || (asksWord && !sandboxDestroyWordTyped(typed));
  return (
    <ConfirmDestructiveDialog
      blockedReason={blocked ? "" : null}
      open
      onOpenChange={onOpenChange}
      title={`Destroy ${count} ${count === 1 ? "sandbox" : "sandboxes"}?`}
      description={
        <>
          <span className="mb-3 flex max-h-60 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60">
            {targets.map((target) => (
              <BatchTarget
                key={target.sandboxId}
                target={target}
                current={current.get(target.sandboxId) ?? null}
                outcome={batch.results?.get(target.sandboxId)?.outcome ?? null}
                onEnds={onEnds}
              />
            ))}
          </span>
          {ending === null ? null : (
            <>
              This ends{" "}
              <span className="font-medium text-foreground">{ending}</span>
              .{" "}
            </>
          )}
          {count === 1 ? "Its" : "Their"} files are deleted. This can&apos;t be
          undone.
        </>
      }
      cascadeSummary={null}
      actionLabel={batch.results === null ? `Destroy ${count}` : "Retry"}
      isPending={batch.sending}
      onConfirm={() => {
        if (blocked) return;
        if (asksWord) setWordGiven(true);
        batch.send();
      }}
    >
      {asksWord ? (
        <div className="flex flex-col gap-1.5 px-5 pb-5">
          <Label htmlFor={inputId}>
            <span>
              Type{" "}
              <code className="rounded bg-foreground/8 px-1 py-0.5 font-mono text-ui-xs">
                destroy
              </code>{" "}
              to confirm
            </span>
          </Label>
          <Input
            id={inputId}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            data-testid="sandbox-destroy-selected-word"
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

/** What stands in place of a target's state once the batch has settled it. */
function settledLine(
  outcome: SandboxBatchOutcome | null,
): SandboxBatchTargetLine | null {
  switch (outcome?.kind) {
    case "destroyed":
      return { dot: "resting", text: "Destroyed", ends: 0 };
    case "destroying":
      return { dot: "moving", text: "Destroying…", ends: 0 };
    case "skipped":
      // It moved on after the list was read, so what the list says is not so.
      return { dot: "warning", text: "", ends: 0 };
    default:
      return null;
  }
}

/** Why a target was left, under its name. */
function leftReason(
  outcome: SandboxBatchOutcome | null,
  listed: boolean,
): string | null {
  switch (outcome?.kind) {
    case "skipped":
      return `Skipped · ${outcome.message}`;
    case "failed":
      // One that has left the list since is gone all the same.
      return listed ? `Couldn't be destroyed: ${outcome.message}` : null;
    default:
      return null;
  }
}

/** One target as it is now, and once the batch ends what became of it. */
function BatchTarget(props: {
  readonly target: SandboxBatchTarget;
  /** `null` once it has left the list. */
  readonly current: SandboxSummary | null;
  readonly outcome: SandboxBatchOutcome | null;
  readonly onEnds: (id: string, ends: number | null) => void;
}): ReactNode {
  const { target, current, outcome, onEnds } = props;
  // Only an awake host is read: a report never wakes one that rests.
  const { report } = useSandboxSessionReport(
    target.hostId,
    current?.state === "awake",
  );
  const { dot, text, ends } =
    settledLine(outcome) ??
    sandboxBatchTargetLine(current, target.guard, report);
  // Before paint: a session that starts must not leave the button enabled.
  useLayoutEffect(() => {
    onEnds(target.sandboxId, ends);
  }, [onEnds, target.sandboxId, ends]);
  const reason = leftReason(outcome, current !== null);
  return (
    <span
      data-testid="sandbox-destroy-selected-target"
      className="grid grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2"
    >
      <SandboxRowDot dot={dot} />
      <span className="truncate font-medium text-foreground">
        {target.name}
      </span>
      <span
        className={cn(
          "whitespace-nowrap",
          ends !== 0 && "text-warning-foreground",
        )}
      >
        {text}
      </span>
      {reason === null ? null : (
        <span className="col-span-2 col-start-2 wrap-anywhere">{reason}</span>
      )}
    </span>
  );
}

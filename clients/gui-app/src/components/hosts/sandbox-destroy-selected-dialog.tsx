import { useSandboxPayerLost } from "@/hooks/sandboxes/use-account-credits";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_BATCH_DESTROYING,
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
  SandboxBatchResult,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxSessionReport } from "@/hooks/sandboxes/use-sandbox-session-report";
import { cn } from "@/lib/utils";

/**
 * Destroys the ticked sandboxes, any state among them, on one confirmation.
 * It owns the targets it opened on; how each is destroyed follows what it
 * shows of them, and it reads what runs on them for as long as it is open.
 * While anything does, or may, it asks for one word, once.
 */
export function SandboxDestroySelectedDialog(props: {
  readonly targets: readonly SandboxSummary[];
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const [opened] = useState(props.targets);
  const { onOpenChange } = props;
  const listed = useSandboxList(false).data?.sandboxes ?? opened;
  const current = new Map(listed.map((row) => [row.id, row]));
  // One that has left the list is gone: there is nothing to send.
  const targets = opened.flatMap((sandbox) => {
    const now = current.get(sandbox.id);
    if (now === undefined) return [];
    return [
      {
        sandboxId: now.id,
        hostId: now.hostId,
        name: now.displayName,
        guard: sandboxBatchGuardOf(sandbox, now),
      },
    ];
  });
  const batch = useSandboxBatchConfirmation(targets);
  const { results } = batch;
  // With none left to name or to try again, the rows say the rest.
  const allGone = opened.every(({ id }) => {
    const kind = results?.get(id)?.outcome.kind;
    if (kind === "destroyed" || kind === "destroying") return true;
    return kind !== "skipped" && !current.has(id);
  });
  const done = allGone && !batch.sending;
  useLayoutEffect(() => {
    if (done) onOpenChange(false);
  }, [done, onOpenChange]);
  const [ends, setEnds] = useState<ReadonlyMap<string, number | null>>(
    () =>
      new Map(
        opened.map((sandbox) => [
          sandbox.id,
          sandboxBatchTargetLine(
            sandbox,
            // Its words are not read here, only what it ends.
            false,
            sandboxBatchGuardOf(sandbox, sandbox),
            { kind: "unknown" },
          ).ends,
        ]),
      ),
  );
  const onEnds = useCallback((id: string, count: number | null): void => {
    setEnds((previous) => new Map(previous).set(id, count));
  }, []);
  const [typed, setTyped] = useState("");
  const [wordGiven, setWordGiven] = useState(false);
  // How many the first press sent: they leave the list as they go.
  const [sent, setSent] = useState(0);
  const inputId = useId();
  const firstLeft = opened.find(
    ({ id }) =>
      leftReason(results?.get(id)?.outcome ?? null, current.has(id)) !== null,
  );
  const firstLeftRow = useRef<HTMLSpanElement>(null);
  // Once as each batch ends, so the list stays where the person moves it.
  useLayoutEffect(() => {
    if (results !== null)
      firstLeftRow.current?.scrollIntoView({ block: "nearest" });
  }, [results]);

  const count = batch.sending || results !== null ? sent : batch.pending.length;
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
          {/* As tall as leaves a row cut, short names or wrapped ones, where
              there are more below. */}
          <span className="mb-3 flex max-h-55 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60">
            {opened.map((sandbox) => (
              <BatchTarget
                key={sandbox.id}
                rowRef={sandbox === firstLeft ? firstLeftRow : null}
                opened={sandbox}
                current={current.get(sandbox.id) ?? null}
                result={results?.get(sandbox.id) ?? null}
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
      actionLabel={results === null ? `Destroy ${count}` : "Retry"}
      isPending={batch.sending}
      onConfirm={() => {
        if (blocked) return;
        if (asksWord) setWordGiven(true);
        if (results === null) setSent(batch.pending.length);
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
      return SANDBOX_BATCH_DESTROYING;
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
      return listed ? `Not destroyed · ${outcome.message}` : null;
    default:
      return null;
  }
}

/** One target as it is now, and once the batch ends what became of it. */
function BatchTarget(props: {
  readonly rowRef: Ref<HTMLSpanElement>;
  readonly opened: SandboxSummary;
  /** `null` once it has left the list. */
  readonly current: SandboxSummary | null;
  readonly result: SandboxBatchResult | null;
  readonly onEnds: (id: string, ends: number | null) => void;
}): ReactNode {
  const { rowRef, opened, current, result, onEnds } = props;
  const outcome = result?.outcome ?? null;
  // Only an awake host is read: a report never wakes one that rests.
  const { report } = useSandboxSessionReport(
    opened.hostId,
    current?.state === "awake",
  );
  const payerLost = useSandboxPayerLost();
  const { dot, text, ends } =
    settledLine(outcome) ??
    sandboxBatchTargetLine(
      current,
      current !== null && payerLost(current),
      sandboxBatchGuardOf(opened, current ?? opened),
      report,
    );
  // Before paint: a session that starts must not leave the button enabled.
  useLayoutEffect(() => {
    onEnds(opened.id, ends);
  }, [onEnds, opened.id, ends]);
  const reason = leftReason(outcome, current !== null);
  const name = current?.displayName ?? result?.name ?? opened.displayName;
  return (
    <span
      ref={rowRef}
      data-testid="sandbox-destroy-selected-target"
      className="grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-3 px-3 py-2"
    >
      <span className="flex h-lh items-center">
        <SandboxRowDot dot={dot} />
      </span>
      {/* What it is doing goes under a name too long to stand beside it. */}
      <span className="flex flex-wrap justify-between gap-x-3">
        <span className="min-w-0 font-medium wrap-anywhere text-foreground">
          {name}
        </span>
        {text === "" ? null : (
          <span
            className={cn(
              "whitespace-nowrap",
              ends !== 0 && "text-warning-foreground",
            )}
          >
            {text}
          </span>
        )}
      </span>
      {reason === null ? null : (
        <span className="col-start-2 wrap-anywhere">{reason}</span>
      )}
    </span>
  );
}

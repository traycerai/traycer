import { useMemo, useState, type ReactNode } from "react";
import { hostSandboxStateWord } from "@traycer/protocol/host/host-status";
import { CircleArrowUp, Laptop, Monitor, Server } from "lucide-react";
import {
  formatBatchUpdateHeaderSummary,
  type HostBatchUpdateReceipt,
  type HostBatchUpdateTarget,
} from "@/components/settings/hosts/hosts-batch-update";
import {
  compareSemver,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { hostPolicyWritable } from "@/hooks/auth/use-host-policy-write-route";
import { useFleetUpdateViews } from "@/hooks/host/use-fleet-update-views";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { hostAppUpdateWarning } from "@/lib/host/host-repair-version";

export function HostsBatchUpdateStatusSummary(props: {
  readonly receipt: HostBatchUpdateReceipt | null;
  readonly envHosts: readonly HostListRowItem[];
}): ReactNode {
  const rowsById = useMemo(() => {
    const map = new Map<string, HostListRowItem>();
    for (const row of props.envHosts) {
      map.set(row.hostId, row);
    }
    return map;
  }, [props.envHosts]);
  const hostIds = useMemo(
    () =>
      props.receipt === null
        ? []
        : props.receipt.results
            .filter((r) => {
              const row = rowsById.get(r.hostId);
              if (row?.kind !== "sandbox") return true;
              return (
                row.sandboxState === "awake" &&
                r.state.kind !== "failed" &&
                (compareSemver(row.currentVersion, r.targetVersion) ?? -1) < 0
              );
            })
            .map((r) => r.hostId),
    [rowsById, props.receipt],
  );
  const updateViewForHost = useFleetUpdateViews(hostIds);

  if (props.receipt === null) return null;
  const summary = formatBatchUpdateHeaderSummary({
    receipt: props.receipt,
    rowsById,
    updateViewForHost,
  });
  if (summary.text.length === 0) return null;
  const failureLabel =
    summary.failures.length === 0
      ? null
      : summary.failures.map((f) => `${f.hostName}: ${f.detail}`).join("\n");

  const node = (
    <span
      data-testid="hosts-batch-update-summary"
      className="text-ui-xs text-muted-foreground"
    >
      {summary.text}
    </span>
  );
  if (failureLabel === null) return node;
  return (
    <TooltipWrapper
      label={failureLabel}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      {node}
    </TooltipWrapper>
  );
}

function BatchTargetRowIcon(props: {
  readonly host: HostListRowItem;
}): ReactNode {
  if (props.host.kind === "sandbox") {
    return <Server className="size-4 shrink-0 text-muted-foreground" />;
  }
  if (props.host.localLabel !== null) {
    return <Laptop className="size-4 shrink-0 text-muted-foreground" />;
  }
  return <Monitor className="size-4 shrink-0 text-muted-foreground" />;
}

function formatTargetVersionLine(
  host: HostBatchUpdateTarget,
  showTarget: boolean,
): string {
  const current =
    host.currentVersion === null ? "Traycer" : `Traycer ${host.currentVersion}`;
  const ver =
    showTarget && host.targetVersion.length > 0
      ? `${current} → ${host.targetVersion}`
      : current;
  if (host.kind === "sandbox") {
    if (host.sandboxBucket === "suspended") {
      return `${ver} · Suspended · updates when it resumes`;
    }
    return `${ver} · ${hostSandboxStateWord(host.sandboxState)}`;
  }
  return ver;
}

interface BatchUpdateDialogProps {
  readonly targets: readonly HostListRowItem[];
  readonly targetVersion: string;
  readonly canEdit: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (
    targets: readonly HostBatchUpdateTarget[],
    fallbackTargetVersion: string,
  ) => Promise<void>;
}

export function HostsBatchUpdateDialog(
  props: BatchUpdateDialogProps & { readonly open: boolean },
): ReactNode {
  return props.open ? <HostsBatchUpdateDialogInner {...props} /> : null;
}

function HostsBatchUpdateDialogInner(props: BatchUpdateDialogProps): ReactNode {
  const write = useWriteSlot<"batch-update">();
  const pending = write.holder !== null;
  // A poll while confirming must change neither the offer nor the write.
  const [snapshot] = useState(() => ({
    fallbackTargetVersion: props.targetVersion,
    targets: props.targets
      .filter((host) => hostPolicyWritable(host.policyRoute))
      .map((host) => ({
        ...host,
        targetVersion: host.latestAvailableVersion ?? props.targetVersion,
      })),
  }));
  const count = snapshot.targets.length;
  const appWarning = hostAppUpdateWarning(
    snapshot.targets.filter((host) => host.isPersonalComputer),
  );
  const noun = count === 1 ? "host" : "hosts";
  const firstVersion = snapshot.targets[0]?.targetVersion;
  const sharedVersion =
    firstVersion &&
    snapshot.targets.every((host) => host.targetVersion === firstVersion)
      ? firstVersion
      : null;
  const title =
    sharedVersion === null
      ? `Update ${count} ${noun}`
      : `Update ${count} ${noun} to Traycer ${sharedVersion}`;
  const disabled =
    !props.canEdit ||
    pending ||
    count === 0 ||
    snapshot.targets.some((host) => host.targetVersion.length === 0);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!pending) props.onOpenChange(next);
      }}
    >
      <DialogContent
        className="w-full sm:max-w-lg"
        data-testid="hosts-batch-update-dialog"
        {...(appWarning === null ? { "aria-describedby": undefined } : {})}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleArrowUp className="size-5 shrink-0 text-primary" />
            <span>{title}</span>
          </DialogTitle>
          {appWarning === null ? null : (
            <DialogDescription className="wrap-anywhere">
              {appWarning}
            </DialogDescription>
          )}
        </DialogHeader>

        <ul
          data-testid="hosts-batch-update-targets"
          className="max-h-72 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60"
        >
          {snapshot.targets.map((host) => (
            <li
              key={host.hostId}
              className="flex min-w-0 items-center gap-3 px-3.5 py-2.5 text-ui-sm"
            >
              <BatchTargetRowIcon host={host} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-baseline gap-1.5 font-medium text-foreground">
                  <span className="min-w-0 truncate">{host.name}</span>
                  {host.isDuplicateName ? (
                    <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">
                      {host.shortId}
                    </span>
                  ) : null}
                </span>
                <span className="text-ui-xs text-muted-foreground">
                  {formatTargetVersionLine(host, sharedVersion === null)}
                </span>
              </div>
              {host.localLabel !== null ? (
                <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-ui-xs font-semibold text-primary">
                  {host.localLabel}
                </span>
              ) : null}
            </li>
          ))}
        </ul>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => props.onOpenChange(false)}
          >
            Not now
          </Button>
          <Button
            type="button"
            disabled={disabled}
            aria-disabled={disabled || undefined}
            data-testid="hosts-batch-update-confirm"
            onClick={() => {
              if (disabled) return;
              const release = write.take("batch-update");
              if (release === null) return;
              void props
                .onConfirm(snapshot.targets, snapshot.fallbackTargetVersion)
                .catch(() => undefined)
                .finally(release);
            }}
          >
            {pending ? (
              <AgentSpinningDots
                className={undefined}
                testId="hosts-batch-update-pending"
                variant={undefined}
              />
            ) : null}
            {`Update ${count} ${noun}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import type { SweepHostScope } from "./use-sweep-host-scope";
import { HOST_PICKER_STATUS_LINE } from "@/components/settings/host-scope/host-picker-action-row";
import { useState, type ReactNode } from "react";
import { ChevronDown, Monitor } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { SweepHostList } from "@/components/epics/sweep-host-list";
import {
  buildSweepHostPickerRows,
  sweepHostChoice,
  type SweepHostPickerRow,
} from "@/components/epics/sweep-host-model";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { getHostBindingSnapshot, useHostBinding } from "@/lib/host/runtime";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import { cn } from "@/lib/utils";

export const SWEEP_HOST_UNCHOSEN_LABEL = "Choose a host";

/** The flow latches its host at open. Only an accepted switch moves its census. */
export interface SweepHostChoice {
  readonly scope: SweepHostScope;
  readonly hostId: string | null;
  readonly unavailableHostId: string | null;
  readonly onSwitch: (hostId: string) => void;
}

export interface SweepHostChoiceView {
  readonly chip: ReactNode;
  readonly hostName: string | null;
}

/** Only a multi-host Sweep mounts the host inventory. Review shares its name. */
export function SweepHostChoiceScope(props: {
  readonly scope: SweepHostScope;
  readonly hostId: string | null;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly currentHostCount: number | null;
  readonly unavailableHostId: string | null;
  readonly disabled: boolean;
  readonly hasSelectionOverrides: boolean;
  readonly onSwitch: (hostId: string) => void;
  readonly render: (view: SweepHostChoiceView) => ReactNode;
}): ReactNode {
  const {
    hosts,
    readHosts,
    isLoading,
    listsResolved,
    listsFailed,
    retryLists,
  } = useHostOptions();
  const inScope = (host: HostScopeOption) =>
    props.scope.hostIds.has(host.hostId);
  const rows = buildSweepHostPickerRows({
    hosts: hosts.filter(inScope),
    defaultHostId: props.hostId,
  });
  const hostName = rows.find((row) => row.isDefault)?.host.name ?? null;
  const awaitingHostName =
    props.hostId !== null && rows.length === 0 && !listsResolved;
  return props.render({
    hostName,
    chip: awaitingHostName ? null : (
      <SweepHostChip
        label={hostName === null ? SWEEP_HOST_UNCHOSEN_LABEL : `on ${hostName}`}
        hostId={props.hostId}
        hostName={hostName}
        unavailableHostName={
          rows.find((row) => row.host.hostId === props.unavailableHostId)?.host
            .name ?? null
        }
        rows={rows}
        readHosts={() => readHosts().filter(inScope)}
        selectedEpicIds={props.selectedEpicIds}
        currentHostCount={props.currentHostCount}
        isLoading={isLoading || props.scope.loading}
        listsFailed={listsFailed || props.scope.failed}
        onRetryLists={() => {
          retryLists();
          props.scope.retry();
        }}
        disabled={props.disabled}
        hasSelectionOverrides={props.hasSelectionOverrides}
        onSwitch={props.onSwitch}
      />
    ),
  });
}

type SweepHostMenu =
  | "closed"
  | "list"
  | "changed"
  | {
      readonly fromHostId: string | null;
      readonly choice: HostChoice;
    };

/** A held question authorizes exactly the destination and terms originally shown. */
function resolveSwitch(
  expected: HostChoice,
  rows: readonly SweepHostPickerRow[],
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
): HostScopeOption | null {
  const row = rows.find(
    (candidate) => candidate.host.hostId === expected.hostId,
  );
  if (
    row === undefined ||
    resolveNamedHostClient(binding, expected.hostId)?.getActiveHostId() !==
      expected.hostId
  )
    return null;
  const current = sweepHostChoice(row, false);
  if (
    current.disabled ||
    current.name !== expected.name ||
    current.kind !== expected.kind ||
    current.offline !== expected.offline ||
    current.ready !== expected.ready ||
    current.ownerKey !== expected.ownerKey ||
    current.immediate !== expected.immediate ||
    current.wakeTermsKey !== expected.wakeTermsKey ||
    current.consequence !== expected.consequence
  )
    return null;
  return row.host;
}

function focusKeepSelection(button: HTMLButtonElement | null): void {
  button?.focus();
}

function SweepHostChip(props: {
  readonly label: string;
  readonly hostId: string | null;
  readonly hostName: string | null;
  readonly unavailableHostName: string | null;
  readonly rows: readonly SweepHostPickerRow[];
  readonly readHosts: () => readonly HostScopeOption[];
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly currentHostCount: number | null;
  readonly isLoading: boolean;
  readonly listsFailed: boolean;
  readonly onRetryLists: () => void;
  readonly disabled: boolean;
  readonly hasSelectionOverrides: boolean;
  readonly onSwitch: (hostId: string) => void;
}): ReactNode {
  const [menu, setMenu] = useState<SweepHostMenu>("closed");
  const binding = useHostBinding();
  const pending = typeof menu === "object" ? menu : null;
  if (
    pending !== null &&
    (pending.fromHostId !== props.hostId ||
      resolveSwitch(pending.choice, props.rows, binding) === null)
  ) {
    setMenu("changed");
  }

  const acceptSwitch = (expected: HostChoice, confirmed: boolean): void => {
    if (props.disabled) return;
    if (expected.hostId === props.hostId) {
      setMenu("closed");
      return;
    }
    // Rebuild the scoped inventory at both gestures. A requester alone cannot
    // say whether a sandbox is still offered under the terms the person saw.
    const rows = buildSweepHostPickerRows({
      hosts: props.readHosts(),
      defaultHostId: props.hostId,
    });
    const host = resolveSwitch(expected, rows, getHostBindingSnapshot());
    if (host === null) {
      setMenu("changed");
      return;
    }
    if (props.hasSelectionOverrides && !confirmed) {
      setMenu({ fromHostId: props.hostId, choice: expected });
      return;
    }
    setMenu("closed");
    if (isSleepingSandboxPick(host)) wakeSandboxOnPick(host, null);
    props.onSwitch(host.hostId);
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <Popover
        open={menu !== "closed"}
        onOpenChange={(open) => setMenu(open ? "list" : "closed")}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={props.disabled}
            aria-haspopup="dialog"
            data-testid="sweep-host-chip"
            className={cn(
              "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/60 px-2 py-1",
              "text-ui-xs text-muted-foreground transition-colors",
              props.disabled
                ? "cursor-not-allowed opacity-60"
                : "hover:bg-foreground/5 hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            )}
          >
            <Monitor className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{props.label}</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          className="w-[min(88vw,24rem)] max-h-[min(var(--radix-popover-content-available-height),24rem)]"
          aria-label="Sweep worktrees on"
          data-testid="sweep-host-popover"
        >
          {menu === "changed" ? (
            <div className="px-1">
              <p role="status" className={HOST_PICKER_STATUS_LINE}>
                The host details changed. Choose again.
              </p>
            </div>
          ) : null}
          {props.hostId !== null && props.hostName === null ? (
            <div className="px-1">
              <p role="status" className={HOST_PICKER_STATUS_LINE}>
                The selected host is missing from this list.
              </p>
            </div>
          ) : null}
          {pending === null && menu !== "closed" ? (
            <SweepHostList
              rows={props.rows}
              selectedEpicIds={props.selectedEpicIds}
              currentHostCount={props.currentHostCount}
              disabled={props.disabled}
              isLoading={props.isLoading}
              listsFailed={props.listsFailed}
              onRetryLists={props.onRetryLists}
              onPick={(choice) => acceptSwitch(choice, false)}
              onDismiss={() => setMenu("closed")}
            />
          ) : null}
          {pending === null ? null : (
            <SweepHostSwitchConfirmation
              choice={pending.choice}
              disabled={props.disabled}
              onCancel={() => setMenu("closed")}
              onConfirm={() => acceptSwitch(pending.choice, true)}
            />
          )}
        </PopoverContent>
      </Popover>
      {props.unavailableHostName === null ? null : (
        <p
          className="text-ui-xs wrap-anywhere text-destructive"
          data-testid="sweep-host-unavailable"
        >
          {props.hostName === null
            ? `Couldn't reach ${props.unavailableHostName}. Choose another host.`
            : `Couldn't reach ${props.unavailableHostName} — still showing ${props.hostName}.`}
        </p>
      )}
    </div>
  );
}

function SweepHostSwitchConfirmation(props: {
  readonly choice: HostChoice;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="sweep-host-switch-confirm"
    >
      <p className="text-ui-sm font-medium wrap-anywhere">
        Switch to {props.choice.name}?
      </p>
      <p className="text-ui-sm wrap-anywhere text-foreground">
        Changing hosts clears this selection.
      </p>
      {props.choice.consequence === null ? null : (
        <p className="text-ui-xs wrap-anywhere text-muted-foreground">
          {props.choice.consequence}
        </p>
      )}
      {props.disabled ? (
        <p className="text-ui-xs text-muted-foreground">
          Wait for the refresh to finish.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          ref={focusKeepSelection}
          onClick={props.onCancel}
          data-testid="sweep-host-switch-keep"
        >
          Keep this selection
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={props.disabled}
          onClick={props.onConfirm}
          data-testid="sweep-host-switch-confirm-action"
        >
          Change host
        </Button>
      </div>
    </div>
  );
}

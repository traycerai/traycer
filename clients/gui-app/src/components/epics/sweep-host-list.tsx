import {
  memo,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { HostOptionRow } from "@/components/settings/host-scope/host-option-row";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { HOST_PICKER_STATUS_LINE } from "@/components/settings/host-scope/host-picker-action-row";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useEpicSweepHostWorktreeCount } from "@/hooks/epic/use-epic-sweep-host-worktree-count-query";
import {
  sweepHostChoice,
  sweepHostCountLabel,
  type SweepHostPickerRow,
} from "@/components/epics/sweep-host-model";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createSweepRowObserver,
  type ObserveSweepRow,
} from "./sweep-host-row-visibility";

interface SweepHostListProps {
  readonly rows: readonly SweepHostPickerRow[];
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly currentHostCount: number | null;
  readonly disabled: boolean;
  readonly isLoading: boolean;
  readonly listsFailed: boolean;
  readonly onRetryLists: () => void;
  readonly onPick: (choice: HostChoice) => void;
  readonly onDismiss: () => void;
}

export function SweepHostList(props: SweepHostListProps): ReactNode {
  useRegisteredHostsPollLiveness();
  const [observe] = useState(createSweepRowObserver);
  const [refusedIds, setRefusedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const reportRequester = useCallback((id: string, refused: boolean) => {
    setRefusedIds((previous) => {
      if (previous.has(id) === refused) return previous;
      const next = new Set(previous);
      if (refused) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const rows = new Map(props.rows.map((row) => [row.host.hostId, row]));
  const choices = Array.from(rows.values(), (row) => {
    const choice = sweepHostChoice(row, refusedIds.has(row.host.hostId));
    return props.disabled ? { ...choice, disabled: true } : choice;
  });
  const status = sweepListStatus(props);
  const footer = props.disabled ? (
    <>
      <p role="status" className={HOST_PICKER_STATUS_LINE}>
        Wait for the refresh to finish.
      </p>
      {status}
    </>
  ) : (
    status
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-col"
      data-testid="sweep-host-options"
    >
      {rows.size > 0 ? (
        <HostChoiceList
          choices={choices}
          selectedId={
            props.rows.find((row) => row.isDefault)?.host.hostId ?? null
          }
          recentIds={[]}
          heading="Sweep worktrees on"
          alwaysShowSearch={false}
          onChoose={(id: string) => {
            const choice = choices.find((candidate) => candidate.hostId === id);
            if (choice !== undefined && !choice.disabled) props.onPick(choice);
          }}
          refreshControl={<HostPickerRefreshControl />}
          onDismiss={props.onDismiss}
          renderRow={(choice: HostChoice) => {
            const row = rows.get(choice.hostId);
            if (row === undefined) return null;
            return (
              <SweepHostRow
                row={row}
                name={choice.name}
                currentHostCount={props.currentHostCount}
                selectedEpicIds={props.selectedEpicIds}
                disabled={choice.disabled}
                observe={observe}
                reportRequester={reportRequester}
              />
            );
          }}
          footer={footer}
        />
      ) : (
        <div className="flex flex-col gap-1 p-1">
          <div className="flex items-center justify-between gap-2 ps-2 pe-1 pt-0.5">
            <h3 className="min-w-0 text-ui-sm font-semibold">
              Sweep worktrees on
            </h3>
            <HostPickerRefreshControl />
          </div>
          {footer}
        </div>
      )}
    </div>
  );
}

function sweepListStatus(props: SweepHostListProps): ReactNode {
  const empty = props.rows.length === 0;
  if (props.isLoading) {
    return (
      <p
        className={HOST_PICKER_STATUS_LINE}
        data-testid={empty ? "sweep-host-empty" : "sweep-host-loading-more"}
      >
        {empty ? "Finding your hosts…" : "Loading more hosts…"}
      </p>
    );
  }
  if (props.listsFailed) {
    return (
      <div
        className="flex items-center justify-between gap-2 px-2 py-1"
        data-testid="sweep-host-partial-failure"
      >
        <span className="text-ui-xs text-muted-foreground">
          {empty ? "Couldn't load your hosts." : "Some hosts may be missing"}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={props.onRetryLists}
          data-testid="sweep-host-retry"
        >
          Retry
        </Button>
      </div>
    );
  }
  return empty ? (
    <p className={HOST_PICKER_STATUS_LINE} data-testid="sweep-host-empty">
      No hosts to sweep on.
    </p>
  ) : null;
}

// A requester refusal changes the list, but leaves sibling count queries alone.
const SweepHostRow = memo(function SweepHostRow(props: {
  readonly row: SweepHostPickerRow;
  readonly name: string;
  readonly currentHostCount: number | null;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly observe: ObserveSweepRow;
  readonly reportRequester: (id: string, refused: boolean) => void;
}): ReactNode {
  const [visible, setVisible] = useState(false);
  const { observe } = props;
  const rowRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node !== null) return observe(node, setVisible);
    },
    [observe],
  );
  return (
    <>
      <span ref={rowRef} className="flex min-w-0 items-center">
        <HostOptionRow
          host={props.row.host}
          choiceName={props.name}
          fullName={props.name}
          wrapName={false}
          shortId={null}
        />
      </span>
      {props.row.isDefault ? (
        <SweepCount count={props.currentHostCount} />
      ) : null}
      {visible ? (
        <VisibleSweepHost
          row={props.row}
          disabled={props.disabled}
          selectedEpicIds={props.selectedEpicIds}
          reportRequester={props.reportRequester}
        />
      ) : null}
    </>
  );
});

function VisibleSweepHost(props: {
  readonly row: SweepHostPickerRow;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly reportRequester: (id: string, refused: boolean) => void;
}): ReactNode {
  const { row, reportRequester } = props;
  const hostId = row.host.hostId;
  const requester = useHostClientForHostId(hostId);
  const client = requester?.getActiveHostId() === hostId ? requester : null;
  const refused = client === null;
  useLayoutEffect(() => {
    if (!refused) return;
    reportRequester(hostId, true);
    return () => reportRequester(hostId, false);
  }, [hostId, reportRequester, refused]);
  // The current census is above. A sleeping sandbox can be switched to, but
  // asking for its count is never a reason to dial it.
  if (
    client === null ||
    props.disabled ||
    row.isDefault ||
    !row.host.connectable ||
    isSleepingSandboxPick(row.host)
  )
    return null;
  return (
    <SweepCountQuery client={client} selectedEpicIds={props.selectedEpicIds} />
  );
}

function SweepCountQuery(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly selectedEpicIds: ReadonlySet<string>;
}): ReactNode {
  const count = useEpicSweepHostWorktreeCount({ ...props, enabled: true });
  return <SweepCount count={count} />;
}

function SweepCount(props: { readonly count: number | null }): ReactNode {
  const label = sweepHostCountLabel(props.count);
  return label === null ? null : (
    <span
      className="order-last ms-auto shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums"
      data-testid="sweep-host-count"
    >
      {label}
    </span>
  );
}

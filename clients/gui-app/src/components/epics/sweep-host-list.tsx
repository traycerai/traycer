import {
  memo,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { HostGlyph } from "@/components/settings/host-scope/host-glyph";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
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
  const [observe] = useState(createRowObserver);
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
  const choices = Array.from(rows.values(), (row) =>
    sweepHostChoice(row, props.disabled || refusedIds.has(row.host.hostId)),
  );
  const status = sweepListStatus(props);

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
          footer={status}
        />
      ) : (
        status
      )}
    </div>
  );
}

function sweepListStatus(props: SweepHostListProps): ReactNode {
  const empty = props.rows.length === 0;
  if (props.isLoading) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid={empty ? "sweep-host-empty" : "sweep-host-loading-more"}
      >
        {empty ? "Finding your hosts…" : "Loading more hosts…"}
      </p>
    );
  }
  if (props.listsFailed) {
    return (
      <div
        className="flex items-center justify-between gap-2"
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
          Try again
        </Button>
      </div>
    );
  }
  return empty ? (
    <p
      className="text-ui-sm text-muted-foreground"
      data-testid="sweep-host-empty"
    >
      No hosts to sweep on.
    </p>
  ) : null;
}

type ObserveRow = (
  node: Element,
  setVisible: (visible: boolean) => void,
) => () => void;

/** Browse and search can contain the whole fleet. Share one observer per visit. */
function createRowObserver(): ObserveRow {
  const listeners = new WeakMap<Element, (visible: boolean) => void>();
  if (typeof IntersectionObserver === "undefined") return () => () => {};
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      listeners.get(entry.target)?.(
        entry.isIntersecting && entry.intersectionRatio > 0,
      );
    }
  });
  return (node, setVisible) => {
    listeners.set(node, setVisible);
    observer.observe(node);
    return () => {
      listeners.delete(node);
      observer.unobserve(node);
    };
  };
}

// A requester refusal changes the list, but leaves sibling count queries alone.
const SweepHostRow = memo(function SweepHostRow(props: {
  readonly row: SweepHostPickerRow;
  readonly name: string;
  readonly currentHostCount: number | null;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly observe: ObserveRow;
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
    <span ref={rowRef} className="flex min-w-0 items-center gap-2">
      <HostGlyph host={props.row.host} className="size-4" />
      <span className="min-w-0 wrap-anywhere">{props.name}</span>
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
    </span>
  );
});

function VisibleSweepHost(props: {
  readonly row: SweepHostPickerRow;
  readonly selectedEpicIds: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly reportRequester: (id: string, refused: boolean) => void;
}): ReactNode {
  const { row, reportRequester } = props;
  const requester = useHostClientForHostId(row.host.hostId);
  const client =
    requester?.getActiveHostId() === row.host.hostId ? requester : null;
  const refused = client === null;
  useLayoutEffect(() => {
    reportRequester(row.host.hostId, refused);
  }, [row.host.hostId, reportRequester, refused]);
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
      className="shrink-0 rounded-full border border-primary/25 bg-primary/10 px-1.5 text-ui-xs text-primary"
      data-testid="sweep-host-count"
    >
      {label}
    </span>
  );
}

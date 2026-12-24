import { ImportedUnseenDot } from "@/components/session-import/imported-unseen-dot";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyRowLabel } from "@/components/epics/history-row-facts";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { compareLabels } from "./label-order";
import {
  hasSharedLabelOwner,
  labelOwnerName,
} from "./organization-label-owner";
import type { CSSProperties } from "react";
import { Tag } from "lucide-react";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import {
  useOrganization,
  useOrganizationView,
  useTaskOrganization,
  type DrawnTaskOrganization,
} from "@/hooks/organization/organization-context";

export function OrganizationDot({ color }: { readonly color: string | null }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full bg-[var(--organization-color)]"
      style={
        {
          "--organization-color": color ?? "var(--muted-foreground)",
        } as CSSProperties
      }
    />
  );
}
/** A label as a small chip: its colour dot and its name. */
export function OrganizationLabelChip(props: {
  readonly label: LabelDefinition;
}) {
  return (
    <span className="flex min-w-0 shrink items-center gap-1 rounded border border-border px-1.5 py-0.5 text-ui-xs text-muted-foreground">
      <OrganizationDot color={props.label.color} />
      <span className="truncate">{props.label.name}</span>
    </span>
  );
}
export function OrganizationDetails(props: {
  readonly taskId: string;
  readonly fallback: DrawnTaskOrganization | undefined;
}) {
  const organization = useOrganization();
  const data = useTaskOrganization(props.taskId, props.fallback);
  const showOwners = hasSharedLabelOwner(
    data?.labels ?? [],
    organization?.userId ?? null,
  );
  const collaborators = useEpicCollaboratorsQuery(props.taskId, {
    client: organization?.client ?? null,
    enabled: organization?.supported === true && showOwners,
    poll: false,
    staleTime: 30000,
  });
  if (!data) return null;
  return (
    <div className="space-y-1 text-ui-xs">
      {[...data.labels]
        .sort(compareLabels(organization?.userId ?? null))
        .map((label) => (
          <div
            key={`${label.ownerId}:${label.labelId}`}
            className="flex min-w-0 items-center gap-1.5"
          >
            <Tag className="size-3 shrink-0" />
            <span className="min-w-0 break-words">
              {label.name}
              {label.kind === "system" || showOwners
                ? ` · ${
                    label.ownerId === organization?.userId
                      ? "You"
                      : (collaborators.data?.flatRows.find(
                          (row) => row.userId === label.ownerId,
                        )?.displayName ??
                        labelOwnerName(label, organization?.userId ?? null))
                  }`
                : null}
            </span>
          </div>
        ))}
      <OrganizationSyncNote taskId={props.taskId} labels={data.labels} />
    </div>
  );
}
export function OrganizationMetadata(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly fallback: DrawnTaskOrganization | undefined;
}) {
  const organization = useOrganization();
  const data = useTaskOrganization(props.taskId, props.fallback);
  if (!data || data.labels.length === 0) return null;
  // The order every surface draws labels in, so the chips shown first are the
  // labels whose colours lead the task's sidebar bar.
  const labels = [...data.labels].sort(
    compareLabels(organization?.userId ?? null),
  );
  const visible = labels.slice(0, 2);
  const overflow = labels.length - visible.length;
  const showOwners = hasSharedLabelOwner(
    data.labels,
    organization?.userId ?? null,
  );
  const description = labels
    .map(
      (l) =>
        `Label: ${l.name}${l.kind === "system" || showOwners ? ` (${labelOwnerName(l, organization?.userId ?? null)})` : ""}`,
    )
    .join("; ");
  return (
    <TooltipWrapper
      label={
        <OrganizationDetails taskId={props.taskId} fallback={props.fallback} />
      }
      side="top"
      sideOffset={6}
      align="end"
    >
      <button
        type="button"
        className="pointer-events-auto flex max-w-[35%] min-w-0 shrink items-center gap-1 overflow-hidden rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Task organization: ${description}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          organization?.openDialog({
            kind: "labels",
            taskId: props.taskId,
            canEdit: props.canEdit,
          });
        }}
      >
        {visible.map((label) => (
          <OrganizationLabelChip
            key={`${label.ownerId}:${label.labelId}`}
            label={label}
          />
        ))}
        {overflow > 0 ? (
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            +{overflow}
          </span>
        ) : null}
      </button>
    </TooltipWrapper>
  );
}
/**
 * A History row's one label and how many more the task has: a label being
 * filtered on when it has one. The tooltip lists them all, and a press opens
 * the task's labels; `inert` leaves the press to the row.
 */
export function HistoryRowLabel(props: {
  readonly taskId: string;
  readonly canEdit: boolean;
  readonly fallback: DrawnTaskOrganization | undefined;
  readonly filteredNames: readonly string[];
  readonly inert: boolean;
}) {
  const organization = useOrganization();
  const userId = organization?.userId ?? null;
  const data = useTaskOrganization(props.taskId, props.fallback);
  const shown = historyRowLabel(
    data?.labels ?? [],
    props.filteredNames,
    userId,
  );
  if (shown === null) return null;
  const content = (
    <>
      <OrganizationDot color={shown.label.color} />
      <span className="truncate">{shown.label.name}</span>
      {shown.others > 0 ? (
        <span className="shrink-0">+{shown.others}</span>
      ) : null}
    </>
  );
  const className =
    "flex max-w-full min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground";
  if (props.inert) return <span className={className}>{content}</span>;
  return (
    <TooltipWrapper
      label={
        <OrganizationDetails taskId={props.taskId} fallback={props.fallback} />
      }
      side="top"
      sideOffset={6}
      align="end"
    >
      <button
        type="button"
        // The row's Labels action is the same press for the keyboard.
        tabIndex={-1}
        className={cn(
          className,
          "pointer-events-auto min-h-6 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        )}
        aria-label={`Labels: ${(data?.labels ?? []).map((label) => label.name).join(", ")}`}
        onClick={() => {
          organization?.openDialog({
            kind: "labels",
            taskId: props.taskId,
            canEdit: props.canEdit,
          });
        }}
      >
        {content}
      </button>
    </TooltipWrapper>
  );
}
export function OrganizationSyncNote(props: {
  readonly taskId: string | null;
  readonly labels: readonly LabelDefinition[];
}) {
  const userId = useOrganization()?.userId;
  const scopes = new Set(
    props.labels
      .filter((label) => label.ownerId === userId)
      .map((label) => `label:${label.labelId}`),
  );
  if (props.taskId !== null) {
    scopes.add(`labels:${props.taskId}`);
    scopes.add(`automation:${props.taskId}`);
  }
  // Group delivery has only a collection-wide scope; it cannot identify work
  // affecting this task, so do not present it as this task's pending change.
  return (
    <SyncNote
      waiting={(view) =>
        view.pending.some((pending) => scopes.has(pending.scope))
      }
      signIn={false}
    />
  );
}

/**
 * The same note for a task's Bots order, drawn where the Bots list asks for
 * it: while the computer keeps retrying the person's last reorder, or waits
 * for them to sign in to send it (`status`), which the order's own wait says
 * whatever the rest of the organization's does.
 */
export function BotOrderSyncNote(props: {
  readonly status: "retrying" | "authentication-required";
}) {
  return (
    <SyncNote
      waiting={() => true}
      signIn={props.status === "authentication-required"}
    />
  );
}

function SyncNote(props: {
  readonly waiting: (view: OrganizationView) => boolean;
  /** Whether the edit waits for sign-in, whatever the view's flag says. */
  readonly signIn: boolean;
}) {
  const { waiting, signIn } = props;
  const note = useOrganizationView((view) => {
    if (view === undefined || !waiting(view)) return null;
    return signIn || view.authenticationRequired
      ? "Sign in to sync your changes"
      : "Waiting to sync";
  }, Object.is);
  if (note === null) return null;
  return (
    <p role="status" className="text-ui-xs text-muted-foreground">
      {note}
    </p>
  );
}

/** Cloud tasks use the permanent Imported label; keep older/local history behavior. */
export function HistoryImportedStatus({
  item,
}: {
  readonly item: HistoryItem;
}) {
  const organization = useOrganization();
  if (
    organization?.supported &&
    item.taskType === "epic" &&
    !item.isLocalHome &&
    !item.isPreservedOrphan
  )
    return null;
  return <ImportedUnseenDot epicId={item.epicId} />;
}

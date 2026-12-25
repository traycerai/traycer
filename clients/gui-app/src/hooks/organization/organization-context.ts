import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { createContext, use, useEffect, useId, useMemo } from "react";
import type { StoreApi } from "zustand";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type {
  TaskLabel,
  TaskOrganization,
} from "@traycer/protocol/host/organization/schemas";
import type { OrganizationDialog } from "@/components/organization/organization-dialogs";
import { compareLabels } from "@/components/organization/label-order";

/**
 * Every organization edit a control sends through `command`: labels and the
 * label catalog. A person's Bots order is saved through
 * `BotOrderEditsContext`. A task's personal appearance and personal groups
 * are not among them: the host still answers both for older apps, and this
 * app neither draws nor edits either.
 */
export type OrganizationCommandAction = Extract<
  OrganizationAction,
  { kind: "catalog" | "labels" }
>;

export interface OrganizationContextValue {
  readonly client: HostClient<HostRpcRegistry>;
  readonly supported: boolean;
  /**
   * Whether this host advertised `organization.command` at its last
   * handshake, with `null` for "no handshake yet".
   *
   * Separate from {@link supported}, which also folds in the account's cloud
   * authorization and identity. Only a positive `false` means the host is too
   * old to organize tasks; `null` is a transient unknown, and offering an
   * update on it would name a problem the user does not have.
   */
  readonly hostSupport: boolean | null;
  readonly userId: string | null;
  /**
   * Whether the host reads the catalog a new label names, so a label may be
   * created in a team's catalog. An older host drops the name and would
   * create the label in the person's own.
   */
  readonly createsTeamLabels: boolean;
  /**
   * The host's projection for this host and account, from cache when the
   * subscription is between frames. It is deliberately NOT cleared while
   * {@link supported} is false: a readiness or authorization flap must not
   * empty a menu whose labels are still this account's. Use `supported` to
   * decide whether an edit may be sent, never to decide what to show.
   *
   * Read here, in a handler, and never in render: a render reads its own
   * slice through {@link useOrganizationView}. The view is not part of this
   * value because every frame replaces it, and a frame that moved only the
   * History token or another task's metadata must not re-render a consumer
   * whose slice it left alone.
   */
  readonly readView: () => OrganizationView | undefined;
  /** Calls `listener` after each new view; returns the unsubscribe. */
  readonly subscribeView: (listener: () => void) => () => void;
  readonly register: (key: string, taskIds: readonly string[]) => () => void;
  readonly openDialog: (dialog: OrganizationDialog) => void;
  readonly command: (action: OrganizationCommandAction) => Promise<void>;
  readonly refresh: () => Promise<void>;
}
export const OrganizationContext =
  createContext<OrganizationContextValue | null>(null);
const EMPTY_IDS: readonly string[] = [];

export function useOrganization() {
  return use(OrganizationContext);
}
export function useOrganizationTasks(taskIds: readonly string[]) {
  const organization = useOrganization();
  const register = organization?.register;
  const id = useId();
  const identity = [...new Set(taskIds)].sort().join(",");
  useEffect(
    () => register?.(id, identity ? identity.split(",") : EMPTY_IDS),
    [register, id, identity],
  );
  return organization;
}

const NO_VIEW_SOURCE: Pick<
  OrganizationContextValue,
  "readView" | "subscribeView"
> = {
  readView: () => undefined,
  subscribeView: () => () => undefined,
};

/**
 * The part of the organization view `select` picks, re-rendering only when
 * `isEqual` says the picked value changed. The host replaces the whole view
 * on every frame, so `isEqual` is what keeps a frame that left this slice
 * alone from reaching the component.
 */
export function useOrganizationView<T>(
  select: (view: OrganizationView | undefined) => T,
  isEqual: (a: T, b: T) => boolean,
): T {
  const source = useOrganization() ?? NO_VIEW_SOURCE;
  const store = useMemo(
    (): Pick<
      StoreApi<OrganizationView | undefined>,
      "getState" | "getInitialState" | "subscribe"
    > => ({
      getState: source.readView,
      getInitialState: source.readView,
      subscribe: (listener) => {
        let previous = source.readView();
        return source.subscribeView(() => {
          const next = source.readView();
          listener(next, previous);
          previous = next;
        });
      },
    }),
    [source],
  );
  return useStoreWithEqualityFn(store, select, isEqual);
}

/**
 * What the app draws of a task's organization: its labels. A task's personal
 * appearance and group still arrive with them from older hosts and servers,
 * and nothing reads them.
 */
export type DrawnTaskOrganization = Pick<TaskOrganization, "labels">;

/** One task's organization, re-rendering only when that task's own changes. */
export function useTaskOrganization(
  taskId: string,
  fallback: DrawnTaskOrganization | undefined,
): DrawnTaskOrganization | undefined {
  return useOrganizationView(
    (view) => taskOrganization(view, taskId, fallback),
    sameTaskOrganization,
  );
}

function sameTaskOrganization(
  a: DrawnTaskOrganization | undefined,
  b: DrawnTaskOrganization | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.labels === b.labels || (a.labels.length === 0 && b.labels.length === 0)
  );
}

const NO_COLORS: readonly string[] = [];

/**
 * The owner of the one catalog a task takes its labels from: the team of a
 * team environment's task, as the host names it, otherwise the person. A host
 * that names none serves the person's own catalog. Every surface that lists,
 * ticks or creates a task's labels reads the owner here.
 */
export function taskCatalogOwnerId(
  view: OrganizationTaskSlices | undefined,
  taskId: string,
  userId: string | null,
): string | null {
  const state =
    view !== undefined && Object.hasOwn(view.taskLabels, taskId)
      ? view.taskLabels[taskId]
      : undefined;
  return state?.catalogOwnerId ?? userId;
}

/** {@link taskCatalogOwnerId} of one task, re-rendering only when it changes. */
export function useTaskCatalogOwnerId(taskId: string): string | null {
  const userId = useOrganization()?.userId ?? null;
  return useOrganizationView(
    (view) => taskCatalogOwnerId(view, taskId, userId),
    Object.is,
  );
}

/**
 * Whether a new label may be created in `ownerId`'s catalog: always in the
 * person's own, and in a team's where the host can create one there and the
 * person is in the team.
 */
export function useCreatesLabelsIn(ownerId: string | null): boolean {
  const organization = useOrganization();
  const inTeam = useAuthStore((state) =>
    state.shareableTeams.some((team) => team.teamId === ownerId),
  );
  const hasCatalog = useOrganizationView(
    (view) => view?.catalog.some((label) => label.ownerId === ownerId) === true,
    Object.is,
  );
  if (organization === null || ownerId === null) return false;
  if (ownerId === organization.userId) return true;
  return organization.createsTeamLabels && (inTeam || hasCatalog);
}

/**
 * A task's labels as the sidebar draws them, on a row's colour bar and its
 * card's chips: its custom labels, in the order the Labels panel lists them.
 * A system label is a marker, and neither draws it.
 */
export function drawnTaskLabels(
  labels: readonly TaskLabel[],
): readonly TaskLabel[] {
  return labels.filter((label) => label.kind === "custom").sort(compareLabels);
}

/**
 * The colours of a task's drawn labels ({@link drawnTaskLabels}); none for
 * no task, and none for a label with no colour. Re-renders only when the
 * colours or their order change.
 */
export function useTaskLabelColors(taskId: string | null): readonly string[] {
  return useOrganizationView((view) => {
    const labels =
      taskId === null ? undefined : view?.taskLabels[taskId]?.labels;
    if (labels === undefined) return NO_COLORS;
    return drawnTaskLabels(labels).flatMap((label) =>
      label.color === null ? [] : [label.color],
    );
  }, sameColors);
}

function sameColors(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((color, index) => color === b[index]);
}

/** The parts of a view {@link taskOrganization} reads. */
export type OrganizationTaskSlices = Pick<OrganizationView, "taskLabels">;

function selectTaskSlices(
  view: OrganizationView | undefined,
): OrganizationTaskSlices | undefined {
  if (view === undefined) return undefined;
  return { taskLabels: view.taskLabels };
}

function sameTaskSlices(
  a: OrganizationTaskSlices | undefined,
  b: OrganizationTaskSlices | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.taskLabels === b.taskLabels;
}

/**
 * Every task's labels, for a list that draws many tasks. A frame that moved
 * only the History token, the catalog or the pending queue leaves them
 * untouched (the view cache shares unchanged structure across frames), so it
 * does not reach the list.
 */
export function useOrganizationTaskSlices():
  | OrganizationTaskSlices
  | undefined {
  return useOrganizationView(selectTaskSlices, sameTaskSlices);
}

export function taskOrganization(
  view: OrganizationTaskSlices | undefined,
  taskId: string,
  fallback: DrawnTaskOrganization | undefined,
): DrawnTaskOrganization | undefined {
  if (view === undefined) return fallback;
  const labels =
    (Object.hasOwn(view.taskLabels, taskId)
      ? view.taskLabels[taskId]?.labels
      : undefined) ?? fallback?.labels;
  return labels === undefined ? undefined : { labels };
}

export function organizationPreflight(
  client: HostClient<HostRpcRegistry> | null,
  userId: string | null,
  method:
    | "organization.command"
    | "organization.refresh"
    | "organization.history",
): () => void {
  return () => {
    cloudVerdictPreflight(method)();
    if (
      userId === null ||
      client?.getRequestContextUserId() !== userId ||
      useAuthStore.getState().contextMetadata?.userId !== userId
    )
      throw new Error(
        "Organization account changed. Reopen this control to try again.",
      );
  };
}

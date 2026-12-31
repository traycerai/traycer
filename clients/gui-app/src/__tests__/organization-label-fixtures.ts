import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import type { OrganizationContextValue } from "@/hooks/organization/organization-context";
import {
  organizationViewSource,
  type OrganizationViewSource,
} from "./organization-view-source";

/** The account the labels fixtures sign in as: its own labels are the viewer's. */
export const LABEL_VIEWER_ID = "user-1";

/** A custom label on a task, with the colour the row's bar draws. */
export function customTaskLabel(input: {
  readonly ownerId: string;
  readonly name: string;
  readonly color: string | null;
}): TaskLabel {
  const labelId = `${input.ownerId}-${input.name}`;
  return {
    ownerId: input.ownerId,
    labelId,
    assignmentId: `${labelId}-assignment`,
    kind: "custom",
    systemKey: null,
    name: input.name,
    color: input.color,
    version: "0",
  };
}

/** The viewer's own custom label. */
export function ownTaskLabel(name: string, color: string | null): TaskLabel {
  return customTaskLabel({ ownerId: LABEL_VIEWER_ID, name, color });
}

/** A label the host adds itself: it has a name and never a colour. */
export function systemTaskLabel(
  systemKey: "imported" | "automation",
): TaskLabel {
  return {
    ownerId: "system",
    labelId: systemKey,
    assignmentId: `${systemKey}-assignment`,
    kind: "system",
    systemKey,
    name: systemKey,
    color: null,
    version: "0",
  };
}

/** An organization view carrying `taskLabels`, with no group and no appearance. */
export function labelsView(
  taskLabels: Readonly<Record<string, ReadonlyArray<TaskLabel>>>,
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: Object.fromEntries(
      Object.entries(taskLabels).map(([taskId, labels]) => [
        taskId,
        { labels: [...labels], removed: [] },
      ]),
    ),
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

/** Inert: nothing a row draws sends a request through the client itself. */
const INERT_CLIENT = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "labels-fixture-request",
    handlers: {},
  }),
});

function contextOver(source: OrganizationViewSource): OrganizationContextValue {
  return {
    client: INERT_CLIENT,
    supported: true,
    hostSupport: true,
    userId: LABEL_VIEWER_ID,
    createsTeamLabels: true,
    readView: source.readView,
    subscribeView: source.subscribeView,
    register: () => () => undefined,
    command: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
    openDialog: () => undefined,
  };
}

/**
 * What `OrganizationContext` holds for the signed-in viewer
 * (`LABEL_VIEWER_ID`) once `view` has loaded, for a test that mounts a real
 * row or strip and gives it a view to draw.
 */
export function organizationContextOf(
  view: OrganizationView | undefined,
): OrganizationContextValue {
  return contextOver(organizationViewSource(view));
}

/**
 * An organization context whose labels a test can change after the strip is
 * mounted, the way the host's next frame does: `setTaskLabels` replaces one
 * task's labels and leaves every other task's as they were.
 */
export function labelledOrganization(): {
  readonly context: OrganizationContextValue;
  readonly setTaskLabels: (
    taskId: string,
    labels: ReadonlyArray<TaskLabel>,
  ) => void;
} {
  let byTask: Readonly<Record<string, ReadonlyArray<TaskLabel>>> = {};
  const source = organizationViewSource(labelsView(byTask));
  return {
    context: contextOver(source),
    setTaskLabels: (taskId, labels) => {
      byTask = { ...byTask, [taskId]: labels };
      source.publish(labelsView(byTask));
    },
  };
}

import { useMemo, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import { recordOrganizationCommand } from "./organization-fixture-commands";
import {
  FIXTURE_ORGANIZATION_OWNER_ID,
  useSeededTaskLabelsByTaskId,
} from "./organization-seed";

/**
 * The account the real-Chrome fixtures are signed in as, holding the labels
 * `seedTaskLabelColors` put on each task.
 *
 * The view is DERIVED from the same store the seed writes, so the two cannot
 * disagree. The account accepts every command it is sent and keeps a record
 * of it (`organization-fixture-commands.ts`) for the drivers to read.
 */
export function FixtureOrganizationContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const taskLabels = useSeededTaskLabelsByTaskId();
  const value = useMemo<OrganizationContextValue>(
    () => ({
      client: FIXTURE_CLIENT,
      supported: true,
      hostSupport: true,
      userId: FIXTURE_ORGANIZATION_OWNER_ID,
      createsTeamLabels: true,
      ...organizationViewSource(organizationViewOf(taskLabels)),
      register: () => () => undefined,
      command: (action) => {
        recordOrganizationCommand(action);
        return Promise.resolve(undefined);
      },
      refresh: () => Promise.resolve(undefined),
      openDialog: () => undefined,
    }),
    [taskLabels],
  );
  return (
    <OrganizationContext value={value}>{props.children}</OrganizationContext>
  );
}

/** Inert: nothing on the organization path in a fixture sends a request. */
const FIXTURE_CLIENT = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "fixture-request",
    handlers: {},
  }),
});

/** The account's view: the labels the fixture seeded on each task. */
function organizationViewOf(
  taskLabels: Readonly<Record<string, ReadonlyArray<TaskLabel>>>,
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "1", groups: [], memberships: [] },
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

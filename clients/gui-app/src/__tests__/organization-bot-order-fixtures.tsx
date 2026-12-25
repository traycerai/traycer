import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";

const client = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "bot-order-fixture",
    handlers: {},
  }),
});

/**
 * An organization whose view serves `botOrders` (none when `undefined`), for
 * a surface that reads a person's Bots order through `useTaskBotOrder`.
 */
export function OrganizationBotOrderFixture(props: {
  readonly botOrders: OrganizationView["botOrders"];
  readonly pending?: OrganizationView["pending"];
  readonly authenticationRequired?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: props.authenticationRequired ?? false,
    pending: props.pending ?? [],
    failures: [],
    ...(props.botOrders === undefined ? {} : { botOrders: props.botOrders }),
  };
  const value: OrganizationContextValue = {
    client,
    supported: true,
    hostSupport: true,
    userId: "viewer",
    createsTeamLabels: true,
    readView: () => view,
    subscribeView: () => () => undefined,
    register: () => () => undefined,
    openDialog: () => undefined,
    command: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
  };
  return (
    <OrganizationContext value={value}>{props.children}</OrganizationContext>
  );
}

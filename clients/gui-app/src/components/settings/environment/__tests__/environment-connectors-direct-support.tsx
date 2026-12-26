import { oauthAuthnServer } from "./environment-mcp-servers-test-support";
import { waitFor, within } from "@testing-library/react";
import {
  createRootRoute,
  createRouter,
  createMemoryHistory,
  RouterContextProvider,
} from "@tanstack/react-router";
import { expect } from "vitest";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { type TeamPageHarness } from "./team-configuration-test-support";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import { type ConnectorReturnWire } from "./connector-return-runtime-test-support";
import { connectorNamed } from "./connector-list-test-support";

export function withRouter({
  Wrapper,
}: TeamPageHarness): TeamPageHarness["Wrapper"] {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  return function Page({ children }) {
    return (
      <RouterContextProvider router={router}>
        <Wrapper>{children}</Wrapper>
      </RouterContextProvider>
    );
  };
}

export const BASE = "/api/v3/environments/env-a";
export const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
export const REVISION_CONFLICT_LINE =
  "The connector changed while you were connecting";
export const UNAVAILABLE_LINE = "Something went wrong in Traycer";
/** What the line at the top says while the list can't be read. */
const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
export const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);

export interface ToolsSnapshot {
  readonly tools: { readonly serverId: string; readonly updatedAt: string };
  readonly install: null;
}

/** A row's snapshot names the tools server that row selects, as the reader requires. */
export function toolsSnapshotFor(
  serverId: string,
  updatedAt: string,
): ToolsSnapshot {
  return { tools: { serverId, updatedAt }, install: null };
}

export function toolsSnapshotAt(updatedAt: string): ToolsSnapshot {
  return toolsSnapshotFor(SELECTED_TOOLS_SERVER_ID, updatedAt);
}

/** The prepared selection of each prepare the page sent, in order. */
export function preparedSelections(wire: ConnectorReturnWire): unknown[] {
  return wire.prepares().map((call) => call.body.selection);
}

/** Requests that took either retired start route: the page must never reach one. */
export function legacyStartRequests(harness: TeamPageHarness): string[] {
  return harness.cloudRequests.flatMap((request) => {
    const path = new URL(request.url).pathname;
    return request.method === "POST" &&
      /\/(?:connect|connector-installs\/[a-z]+\/start)$/u.test(path)
      ? [path]
      : [];
  });
}

/** A server the list reports connected, updated no earlier than `updatedAt`. */
export function connectedServer(
  declaration: EnvironmentMcpServerDeclaration,
  updatedAt: string,
) {
  return {
    ...oauthAuthnServer(declaration, "CONNECTED", true),
    updatedAt: Date.parse(updatedAt),
  };
}

export async function rowFor(name: string): Promise<HTMLElement> {
  return waitFor(() => connectorNamed(name));
}

/** A service as the list names it, which for Teams says whose. */
export function listName(entry: {
  readonly id: string;
  readonly name: string;
}) {
  return entry.id === "teams" ? "Teams" : entry.name;
}

/** The row's wait controls are live once the launch has been handed over. */
export async function waitForReturnIdle(row: HTMLElement): Promise<void> {
  await waitFor(() =>
    expect(
      within(row).getByRole("button", { name: "Having trouble?" }),
    ).toHaveProperty("disabled", false),
  );
}

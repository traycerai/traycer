import { render, waitFor } from "@testing-library/react";
import { RecordCommits } from "@/hooks/environment/__tests__/drawn-from-now";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { choose, connectorNamed } from "./connector-list-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { SPINNER } from "./environment-connectors-github-test-support";
import { holdNext, settled } from "./environment-connectors-plain-row-support";

/** A row's standing, its "Turn on" button and its "⋯", as one line. */
function switchSnapshot(row: Element, name: string, standing: string): string {
  const more = row.querySelector<HTMLButtonElement>("[data-connector-menu]");
  if (more === null) return "gone";
  const turnOn = row.querySelector<HTMLButtonElement>(
    `button[aria-label="${CSS.escape(`Turn on ${name}`)}"]`,
  );
  const held = more.getAttribute("aria-disabled") === "true";
  const spins = more.querySelector(SPINNER) !== null;
  return `${standing}|${turnOnSnapshot(turnOn)}|${held ? "held" : "free"}/${spins ? "spin" : "idle"}`;
}

function turnOnSnapshot(turnOn: HTMLButtonElement | null): string {
  if (turnOn === null) return "no-btn";
  return turnOn.disabled ? "btn-disabled" : "btn-enabled";
}

/** The listed connector `name`, or "gone". */
export function rowSnapshot(name: string): string {
  const status = document.querySelector(
    `[data-connector-status="${CSS.escape(name)}"]`,
  );
  const row = status?.closest("li");
  if (status === null || row === null || row === undefined) return "gone";
  return switchSnapshot(row, name, status.textContent);
}

/** A hand-added account's line under GitHub, which says only when it is off. */
export function lineSnapshot(line: HTMLElement, name: string): string {
  if (!line.isConnected) return "gone";
  const standing = line.textContent.includes("Off") ? "off" : "on";
  return switchSnapshot(line, name, standing);
}

/** Draws the Connectors page and waits for `ready` and every read. */
export async function openConnectors<T>(
  harness: TeamPageHarness,
  ready: () => T,
): Promise<T> {
  render(
    <RecordCommits>
      <harness.Wrapper>
        <EnvironmentMcpServersPage />
      </harness.Wrapper>
    </RecordCommits>,
  );
  const found = await waitFor(ready);
  await settled(harness);
  return found;
}

/** Does `action` on the connector and leaves its write at `route` unanswered. */
export async function pressHeld(
  harness: TeamPageHarness,
  route: string,
  name: string,
  action: string,
) {
  const write = holdNext(harness, route);
  choose(connectorNamed(name), action);
  await write.asked();
  return write;
}

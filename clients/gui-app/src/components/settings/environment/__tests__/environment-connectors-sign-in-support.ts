import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import {
  checked,
  press as pressInForm,
} from "./custom-connector-form-test-support";
import {
  connectorNamed,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";
import { BASE } from "./environment-connectors-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

/** Waits for the row of a connector someone added to offer Remove. */
export async function offersRemove(name: string): Promise<void> {
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed(name))).toContain("Remove"),
  );
}

/** The try of a key before it is saved. */
export function acceptKeys(harness: TeamPageHarness): void {
  harness.cloudResponses.set(`POST ${BASE}/mcp-servers/check`, () =>
    checked({ accepted: true }),
  );
}

/** The screen after a key was saved and switched on. */
export async function finishForm(title: string): Promise<void> {
  expect(await screen.findByText(title)).toBeTruthy();
  pressInForm("Done");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

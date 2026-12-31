import {
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  REMOVE_KEY,
  environmentRow,
  makeSecret,
  mountSecretsPage,
  openGate,
  rowOf,
  settled,
  type HarnessState,
  type MountedPage,
} from "./secrets-page-environment-test-support";
import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import {
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { RoleStore } from "./secrets-page-environment-test-page";

export const STRIPE = makeSecret({ name: "STRIPE_KEY" });
export const OTHER = makeSecret({ secretId: SECRET_2_ID, name: "OTHER_KEY" });
export const THIRD = makeSecret({
  secretId: SECRET_EXTRA_ID,
  name: "THIRD_KEY",
});

/** Draws the page on a server that removes `max` secrets at once. */
export async function mountBulk(options: {
  readonly secrets: HarnessState["secrets"];
  readonly max: number;
  readonly roleStore: RoleStore | undefined;
}): Promise<MountedPage> {
  const mounted = mountSecretsPage({
    source: personalPoolSource(),
    secrets: options.secrets,
    capabilities: { bulkRemove: { max: options.max } },
    roleStore: options.roleStore,
  });
  for (const secret of options.secrets) await environmentRow(secret.name);
  await settled(mounted.harness);
  return mounted;
}

export function boxOf(name: string): HTMLElement {
  return within(rowOf(name)).getByRole("checkbox", { name: `Select ${name}` });
}

/** The header's Select, which starts selecting. */
export function selectButton(): HTMLElement {
  return screen.getByRole("button", { name: "Select secrets" });
}

/** The header's Select all, there only while the list is being selected from. */
export function selectAll(): HTMLElement {
  return screen.getByTestId("secrets-select-all");
}

/** Whether the row's box is drawn without a pointer or the focus on it. */
export function boxShows(name: string): boolean {
  return !boxOf(name).classList.contains("opacity-0");
}

export function isChecked(box: HTMLElement): boolean {
  return box.getAttribute("aria-checked") === "true";
}

export async function tick(
  user: UserEvent,
  ...names: readonly string[]
): Promise<void> {
  for (const name of names) await user.click(boxOf(name));
}

/** The bar's words, "2 selected"; null while there is no bar. */
export function selectedLine(): string | null {
  const bar = screen.queryByTestId("secrets-selection-bar");
  return bar === null ? null : within(bar).getByText(/ selected$/).textContent;
}

export async function openConfirmation(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByTestId("secrets-selection-remove"));
  return screen.findByTestId("confirm-destructive-dialog");
}

export function confirmButton(): HTMLElement {
  return screen.getByTestId("confirm-action");
}

/** Opens the confirmation over what is selected and removes it. */
export async function removeSelected(user: UserEvent): Promise<void> {
  await openConfirmation(user);
  await user.click(confirmButton());
}

/** Why the last Remove left this row, or what else it has to say. */
export function rowAlert(name: string): string | null {
  return within(rowOf(name)).queryByRole("alert")?.textContent ?? null;
}

/**
 * From here on, each bulk Remove is applied and answered only once the test
 * releases it. The array grows as the requests arrive.
 */
export function holdRemoves(harness: TeamPageHarness): Array<() => void> {
  const answer = harness.cloudResponses.get(REMOVE_KEY);
  if (answer === undefined) throw new Error(`No handler for ${REMOVE_KEY}`);
  const held: Array<() => void> = [];
  harness.cloudResponses.set(REMOVE_KEY, async (request) => {
    const gate = openGate();
    held.push(gate.resolve);
    await gate.promise;
    return answer(request);
  });
  return held;
}

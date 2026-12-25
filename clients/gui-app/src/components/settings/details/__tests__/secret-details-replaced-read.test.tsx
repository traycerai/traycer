// First: its mocks must be registered before anything loads what they replace.
import {
  holdLists,
  makeSecret,
  mountSecretsPage,
  plainListReads,
  settled,
  type MountedPage,
} from "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { personalPoolSource } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { useAuthStore } from "@/stores/auth/auth-store";

beforeEach(() => {
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "me" },
  });
});

afterEach(() => {
  useAuthStore.setState({ contextMetadata: null });
});

/** What a new revision of the environment does to the page's reads. */
function refresh(page: MountedPage): void {
  void invalidateEnvironmentReads(page.harness.queryClient, SECRET_READS);
}

/**
 * Details, opened while the page's list read is out and waiting on it, once two
 * refreshes have replaced that read. One would not do: who began a read follows
 * its first replacement, so a single retry would pass.
 */
async function openOnReplacedRead(listFails: boolean) {
  // Only the form of a server that doesn't save environment secrets has Details.
  const page = mountSecretsPage({
    source: personalPoolSource(),
    capabilities: { environmentSecretsWrite: false },
    secrets: [makeSecret({ name: "API_KEY" })],
    renderMode: "framed",
  });
  const row = await screen.findByTestId("secret-row");
  await settled(page.harness);
  const before = plainListReads(page.harness);
  const held = holdLists(page.harness);
  refresh(page);
  await waitFor(() => expect(held).toHaveLength(1));

  await userEvent
    .setup()
    .click(within(row).getByRole("button", { name: "Details" }));
  const drawer = await screen.findByRole("dialog");
  await waitFor(() =>
    expect(page.harness.paramsOf("environment.history")).toHaveLength(1),
  );
  page.state.plainListFailing = listFails;
  for (const reads of [2, 3]) {
    refresh(page);
    await waitFor(() => expect(held).toHaveLength(reads));
  }
  held.forEach((release) => release());
  return {
    drawer,
    listReads: () => plainListReads(page.harness) - before,
  };
}

describe("Details on a list read that refreshes replaced", () => {
  it("shows what the last replacement answered, without a list read of its own", async () => {
    const { drawer, listReads } = await openOnReplacedRead(false);

    expect(await within(drawer).findByText("Set")).toBeTruthy();
    expect(listReads()).toBe(3);
  });

  it("says it couldn't load when the replacement fails", async () => {
    const { drawer } = await openOnReplacedRead(true);

    expect(
      await within(drawer).findByText("Couldn't load details."),
    ).toBeTruthy();
  });
});

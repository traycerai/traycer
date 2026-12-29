import { setupConnectorUser } from "@/__tests__/connector-user";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  GITHUB_ACCOUNT_PATHS,
  DENIED_LINE,
  accountItem,
  json,
} from "./environment-connectors-github-test-support";
import {
  GITHUB_AWAITING_RESULT,
  githubAccount,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  LIST_TITLE,
  CONNECTED,
  refused,
  mount,
  type Page,
  github,
  answerClaim,
  openAccountList,
  LIT,
  startTrip,
  accountButton,
  expectNoTripLeft,
} from "./environment-connectors-github-parts-support";

describe("the highlight where nothing new is connected", () => {
  it.each([
    {
      after: "the person's cancel",
      run: async (page: Page) => {
        await setupConnectorUser().click(
          within(github()).getByRole("button", { name: "Cancel" }),
        );
        await expectNoTripLeft(page);
      },
    },
    {
      after: "a cancel on GitHub",
      run: async (page: Page) => {
        await answerClaim(page, refused("connector_access_denied"));
        await within(github()).findByText(DENIED_LINE);
      },
    },
    {
      after: "the way back to the list of accounts",
      run: async (page: Page) => {
        await answerClaim(page, { kind: "github-accounts" });
        await screen.findByRole("dialog", { name: LIST_TITLE });
      },
    },
    {
      after: "a request sent to an owner",
      run: async (page: Page) => {
        page.world.accounts = [
          CONNECTED,
          githubAccount(2, {
            status: "awaiting_approval",
            statusReason: "github_install_requested",
          }),
        ];
        await answerClaim(page, GITHUB_AWAITING_RESULT);
        await expectNoTripLeft(page);
        accountItem(github(), "octo-2");
      },
    },
  ])("stays dark after $after", async ({ run }) => {
    const page = await startTrip([CONNECTED]);

    await run(page);

    expect(github().classList).not.toContain(LIT);
  });

  it("stays dark after a direct Connect that is refused", async () => {
    const page = await mount([CONNECTED], true);
    page.harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => json(409, { code: "github_owner_required" }),
    );
    await openAccountList();

    await setupConnectorUser().click(await accountButton("Connect octo-other"));
    await within(github()).findByText(/Only an owner can connect it/);
    await settled(page.harness);

    expect(github().classList).not.toContain(LIT);
  });
});

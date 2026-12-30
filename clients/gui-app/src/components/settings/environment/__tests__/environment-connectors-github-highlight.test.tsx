import { setupConnectorUser } from "@/__tests__/connector-user";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  GITHUB_ACCOUNT_PATHS,
  json,
} from "./environment-connectors-github-test-support";
import { githubConnectedResult } from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  CONNECTED,
  OTHER,
  mount,
  github,
  press,
  list,
  answerClaim,
  openAccountList,
  LIT,
  startTrip,
  accountButton,
} from "./environment-connectors-github-parts-support";

describe("the highlight of a row that was just connected", () => {
  it("does not play when the list of a connected GitHub is closed", async () => {
    await mount([CONNECTED], true);
    await openAccountList();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(list()).toBeNull());
    expect(github().classList).not.toContain("connector-row-connected");
  });

  it.each([
    { which: "first", held: [], account: CONNECTED },
    { which: "second", held: [CONNECTED], account: OTHER },
  ])(
    "plays when a trip connects the $which account",
    async ({ held, account }) => {
      const page = await startTrip(held);
      page.world.accounts = [...held, account];

      await answerClaim(page, githubConnectedResult(account));

      await waitFor(() => expect(github().classList).toContain(LIT));
    },
  );

  it("plays once: not again after a search or a change of part", async () => {
    const page = await startTrip([]);
    page.world.accounts = [CONNECTED];
    await answerClaim(page, githubConnectedResult(CONNECTED));
    await waitFor(() => expect(github().classList).toContain(LIT));

    // jsdom has no AnimationEvent, so React listens for the prefixed name.
    fireEvent(github(), new Event("webkitAnimationEnd", { bubbles: true }));

    expect(github().classList).not.toContain(LIT);
    const search = screen.getByRole("searchbox", { name: "Search connectors" });
    const user = setupConnectorUser();
    await user.type(search, "linear");
    await user.clear(search);
    press("Add a connector");
    press("Your connectors");
    await settled(page.harness);
    expect(github().classList).not.toContain(LIT);
  });

  it("plays when an account is connected from the list", async () => {
    const page = await mount([CONNECTED], true);
    page.harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => {
        page.world.accounts = [CONNECTED, OTHER];
        return json(200, githubConnectedResult(OTHER));
      },
    );
    await openAccountList();

    await setupConnectorUser().click(await accountButton("Connect octo-other"));

    await waitFor(() =>
      expect(github().classList).toContain("connector-row-connected"),
    );
  });
});

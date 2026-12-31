import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isTile } from "./connector-list-test-support";
import {
  GITHUB_ACCOUNT_PATHS,
  environmentARead,
  json,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  githubConnectedResult,
} from "./environment-connectors-support";
import { wireJson } from "./connector-return-runtime-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import {
  LIST_TITLE,
  accountButton,
  CONNECTED,
  mount,
  type Page,
  github,
  tab,
  openPart,
  press,
  pressTile,
  installOnAnotherAccount,
  leaveForGithub,
} from "./environment-connectors-github-parts-support";

/** Fails the services read, waits until that is in, then lets it work again. */
async function failThenRecover(page: Page): Promise<void> {
  const path = `GET ${CONNECTOR_SERVICES_PATH}`;
  const good = page.harness.cloudResponses.get(path);
  if (good === undefined) throw new Error("The services have no answer.");
  const reread = () =>
    act(() =>
      page.harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );
  page.harness.cloudResponses.set(path, () => json(503, {}));
  await reread();
  expect(environmentARead(page.harness).state.status).toBe("error");
  await settled(page.harness);
  page.harness.cloudResponses.set(path, good);
  await reread();
  await settled(page.harness);
}

function category(name: string): HTMLElement {
  const categories = screen.getByRole("group", {
    name: "Category",
    hidden: true,
  });
  return within(categories).getByRole("button", { name, hidden: true });
}

describe("a read of the services that fails while GitHub is being connected", () => {
  it.each([
    {
      by: "a trip",
      knownUser: false,
      begin: leaveForGithub,
    },
    {
      by: "the open list of accounts",
      knownUser: true,
      begin: async () => {
        await pressTile();
        await screen.findByRole("dialog", { name: LIST_TITLE });
      },
    },
  ])(
    "moves neither the part nor the category, begun by $by",
    async ({ knownUser, begin }) => {
      const page = await mount([], knownUser);
      await begin(page);
      press("Add a connector");
      fireEvent.click(category("Productivity"));

      await failThenRecover(page);

      expect(openPart()).toBe("add");
      expect(category("Productivity").getAttribute("aria-pressed")).toBe(
        "true",
      );
    },
  );
});

/**
 * The list of accounts over a trip, opened by coming back with no answer, after
 * the person chose a category.
 */
async function listOverTrip(): Promise<Page> {
  const page = await installOnAnotherAccount();
  press("Add a connector");
  fireEvent.click(category("Productivity"));
  fireEvent.focus(window);
  await screen.findByRole("dialog", { name: LIST_TITLE });
  await waitFor(() => expect(openPart()).toBe("yours"));
  await settled(page.harness);
  return page;
}

/** Every part that opens from here on, the present one first. */
function watchParts(): { readonly seen: string[]; readonly stop: () => void } {
  const seen: string[] = [openPart()];
  const observer = new MutationObserver(() => {
    if (seen.at(-1) !== openPart()) seen.push(openPart());
  });
  const switches = tab("Add a connector").parentElement;
  if (switches === null) throw new Error("The tabs have no list.");
  observer.observe(switches, { attributes: true, subtree: true });
  return { seen, stop: () => observer.disconnect() };
}

describe("a press in the list that stands over a trip", () => {
  it.each(["Connect octo-org", "Install on another account"])(
    "%s never leaves your connectors, and keeps the category",
    async (name) => {
      const page = await listOverTrip();
      page.harness.cloudResponses.set(
        `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
        () => {
          page.world.accounts = [CONNECTED];
          return json(200, githubConnectedResult(CONNECTED));
        },
      );
      const button = await accountButton(name);
      const parts = watchParts();

      await setupConnectorUser().click(button);
      await settled(page.harness);
      parts.stop();

      expect(parts.seen).toEqual(["yours"]);
      expect(category("Productivity").getAttribute("aria-pressed")).toBe(
        "true",
      );
    },
  );

  it("leaves GitHub to end as any trip does when ending it failed", async () => {
    const page = await listOverTrip();
    page.server.attempt = (_call, operation) =>
      operation === "cancel" ? wireJson(500, {}) : null;
    await setupConnectorUser().click(await accountButton("Connect octo-org"));
    const again = await within(github()).findByRole("button", {
      name: "Cancel again",
    });
    page.server.attempt = () => null;

    await setupConnectorUser().click(again);

    await waitFor(() => expect(isTile(github())).toBe(true));
  });
});

import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddServices, type AddableService } from "../add-services";
import type { ChannelService } from "../channel-row";

function service(provider: ChannelService): AddableService {
  return { provider, disabled: false, onPress: () => undefined };
}

afterEach(cleanup);

const SERVICES: readonly AddableService[] = [
  service("telegram"),
  service("teams"),
  service("discord"),
  service("jira"),
  service("gitlab"),
  service("linear"),
  service("github"),
  service("slack"),
];

function tree(
  services: readonly AddableService[],
  inChatService: boolean,
): ReactNode {
  return (
    <AddServices services={services} inChatService={inChatService}>
      {null}
    </AddServices>
  );
}

describe("AddServices for a bot in no chat service", () => {
  it("shows one tile per service in a set order, with no Add button", () => {
    render(tree(SERVICES, false));

    const group = screen.getByRole("group", { name: "Add" });
    const tiles = within(group).getAllByRole("button");
    const names = [
      "Slack",
      "GitHub",
      "Linear",
      "GitLab",
      "Jira",
      "Discord",
      "Teams",
      "Telegram",
    ];

    expect(tiles.map((tile) => tile.getAttribute("aria-label"))).toEqual(
      names.map((name) => `Add to ${name}`),
    );
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("presses only the chosen service, and not a disabled one", async () => {
    const user = userEvent.setup();
    const slack = vi.fn();
    const github = vi.fn();
    const linear = vi.fn();
    render(
      tree(
        [
          { provider: "slack", disabled: false, onPress: slack },
          { provider: "github", disabled: false, onPress: github },
          { provider: "linear", disabled: true, onPress: linear },
        ],
        false,
      ),
    );

    await user.click(screen.getByRole("button", { name: "Add to GitHub" }));
    const disabled = screen.getByRole("button", { name: "Add to Linear" });
    expect(disabled.hasAttribute("disabled")).toBe(true);
    await user.click(disabled);

    expect(github).toHaveBeenCalledTimes(1);
    expect(slack).not.toHaveBeenCalled();
    expect(linear).not.toHaveBeenCalled();
  });
});

describe("AddServices for a bot in a chat service", () => {
  it("keeps the tiles behind Add, which shows and hides them", async () => {
    const user = userEvent.setup();
    render(tree(SERVICES, true));
    const add = screen.getByRole("button", { name: "Add" });
    expect(add.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group")).toBeNull();

    await user.click(add);

    expect(add.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(screen.getByRole("group", { name: "Add" })).getAllByRole("button"),
    ).toHaveLength(SERVICES.length);

    await user.click(add);

    expect(add.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("folds the tiles again once one of them is pressed", async () => {
    const user = userEvent.setup();
    const github = vi.fn();
    render(
      tree([{ provider: "github", disabled: false, onPress: github }], true),
    );
    const add = screen.getByRole("button", { name: "Add" });
    await user.click(add);

    await user.click(screen.getByRole("button", { name: "Add to GitHub" }));

    expect(github).toHaveBeenCalledTimes(1);
    expect(add.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("folds the tiles when the first chat service arrives", () => {
    const view = render(tree(SERVICES, false));
    expect(screen.getByRole("group", { name: "Add" })).not.toBeNull();

    view.rerender(tree(SERVICES, true));

    expect(screen.queryByRole("group")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add" }).getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("AddServices with nothing left to add", () => {
  it.each([false, true])(
    "offers neither button nor tiles (in a chat service: %s)",
    (inChatService) => {
      render(tree([], inChatService));

      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("group")).toBeNull();
    },
  );
});

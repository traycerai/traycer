import { useState, type ReactNode } from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Pencil, Trash2, Unplug } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChannelSwitch, type ChannelRowMenu } from "../channel-row";
import { ChannelSubmenu } from "../channel-submenu";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "../service-row";

const CONNECTED: ServiceRowStatus = { text: "@triage_bot", tone: "plain" };
const DESKTOP_WIDTH = window.innerWidth;
const PHONE_WIDTH = 390;

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

function menuOf(overrides: Partial<ChannelRowMenu>): ChannelRowMenu {
  return {
    expanded: false,
    disabled: false,
    setAnchor: () => undefined,
    onPress: () => undefined,
    ...overrides,
  };
}

function Row(props: {
  readonly menu: ChannelRowMenu | null;
  readonly status: ServiceRowStatus;
}): ReactNode {
  return (
    <ServiceRow provider="telegram" status={props.status} menu={props.menu}>
      {null}
    </ServiceRow>
  );
}

function RowWithPanel(props: {
  readonly onSwitch: (on: boolean) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <ServiceRow
        provider="telegram"
        status={CONNECTED}
        menu={{
          expanded: open,
          disabled: false,
          setAnchor,
          onPress: () => setOpen(true),
        }}
      >
        <ChannelSwitch
          provider="telegram"
          checked={false}
          disabled={false}
          onChange={props.onSwitch}
        />
      </ServiceRow>
      <button type="button">Elsewhere</button>
      {open && anchor !== null ? (
        <ChannelSubmenu
          anchor={anchor}
          name="Telegram panel"
          title="Telegram"
          footer={null}
          onClose={() => setOpen(false)}
        >
          Panel body
        </ChannelSubmenu>
      ) : null}
    </>
  );
}

afterEach(cleanup);

const HEARS: ServiceRowStatus = {
  text: "@Reviewer",
  detail: " · everything in Engineering › Alerts",
  tone: "plain",
};
const HEARS_WHOLE = "@Reviewer · everything in Engineering › Alerts";

/** jsdom lays nothing out, so every element is 0 wide until told otherwise. */
function cutEveryLine(): void {
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(500);
}

describe("a line with a detail", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is said whole over the row's button where it is cut", async () => {
    cutEveryLine();
    const user = userEvent.setup();
    render(<Row status={HEARS} menu={menuOf({})} />);

    await user.tab();

    expect((await screen.findByRole("tooltip")).textContent).toBe(HEARS_WHOLE);
  });

  it("has no tooltip where it fits", async () => {
    const user = userEvent.setup();
    render(<Row status={HEARS} menu={menuOf({})} />);

    await user.tab();

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Telegram settings" }),
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("is not said by itself when a line that was pointed at is cut later", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <Row status={HEARS} menu={menuOf({})} />
      </TooltipProvider>,
    );
    const settings = screen.getByRole("button", { name: "Telegram settings" });
    await user.hover(settings);
    await user.unhover(settings);

    cutEveryLine();
    rerender(
      <TooltipProvider delayDuration={0}>
        <Row
          status={{ ...HEARS, detail: " · everything in General" }}
          menu={menuOf({})}
        />
      </TooltipProvider>,
    );

    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("is said whole over the line itself where there is nothing to open", async () => {
    cutEveryLine();
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <Row status={HEARS} menu={null} />
      </TooltipProvider>,
    );

    await user.hover(screen.getByText("@Reviewer"));

    expect((await screen.findByRole("tooltip")).textContent).toBe(HEARS_WHOLE);
  });
});

describe("ServiceRow", () => {
  it("offers its settings button, described by the status, and presses it", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    render(<Row status={CONNECTED} menu={menuOf({ onPress })} />);

    const button = screen.getByRole("button", {
      name: "Telegram settings",
      description: "@triage_bot",
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("says when its menu is expanded", () => {
    render(<Row status={CONNECTED} menu={menuOf({ expanded: true })} />);

    expect(
      screen
        .getByRole("button", { name: "Telegram settings" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("keeps the status but no button when there is nothing to open", () => {
    render(<Row status={CONNECTED} menu={null} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("@triage_bot");
  });

  it("cannot be pressed while its menu is disabled", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    render(
      <Row status={CONNECTED} menu={menuOf({ disabled: true, onPress })} />,
    );

    const button = screen.getByRole("button", { name: "Telegram settings" });
    expect(button.hasAttribute("disabled")).toBe(true);
    await user.click(button);

    expect(onPress).not.toHaveBeenCalled();
  });

  it("changes its status inside the one live region", () => {
    const view = render(
      <Row status={{ text: "Connecting", tone: "waiting" }} menu={null} />,
    );
    const region = screen.getByRole("status");
    expect(region.textContent).toContain("Connecting");

    view.rerender(
      <Row status={{ text: "Couldn't connect", tone: "failed" }} menu={null} />,
    );

    expect(screen.getByRole("status")).toBe(region);
    expect(region.textContent).toBe("Couldn't connect");
  });

  it("keeps its panel open for the row's own controls and closes it outside", async () => {
    const user = userEvent.setup();
    const onSwitch = vi.fn();
    render(<RowWithPanel onSwitch={onSwitch} />);
    await user.click(screen.getByRole("button", { name: "Telegram settings" }));
    expect(
      screen.getByRole("dialog", { name: "Telegram panel" }),
    ).not.toBeNull();

    await user.click(screen.getByRole("switch", { name: "Telegram" }));

    expect(onSwitch).toHaveBeenCalledWith(true);
    expect(
      screen.getByRole("dialog", { name: "Telegram panel" }),
    ).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Telegram panel" }),
      ).toBeNull(),
    );
  });
});

function actions(): {
  readonly list: readonly ServiceRowAction[];
  readonly rename: () => void;
  readonly reconnect: () => void;
  readonly disconnect: () => void;
} {
  const rename = vi.fn();
  const reconnect = vi.fn();
  const disconnect = vi.fn();
  const base = { external: false, destructive: false, disabled: false };
  return {
    list: [
      { ...base, icon: Pencil, label: "Rename", onSelect: rename },
      {
        ...base,
        icon: Unplug,
        label: "Reconnect",
        disabled: true,
        onSelect: reconnect,
      },
      {
        ...base,
        icon: Trash2,
        label: "Disconnect",
        destructive: true,
        onSelect: disconnect,
      },
    ],
    rename,
    reconnect,
    disconnect,
  };
}

function renderActions(list: readonly ServiceRowAction[]): void {
  render(
    <ServiceRowActions
      provider="telegram"
      handle="@triage_bot"
      actions={list}
      setButton={() => undefined}
    />,
  );
}

describe("ServiceRowActions in a window", () => {
  it("keeps a problem visible and puts Resume in its menu for a paused service", async () => {
    const user = userEvent.setup();
    const resume = vi.fn();
    render(
      <ServiceRow
        provider="discord"
        status={{ text: "Discord needs attention", tone: "attention" }}
        menu={menuOf({})}
        pause={{ paused: true, pending: false, failed: false, toggle: resume }}
      >
        <ServiceRowActions
          provider="discord"
          handle="Triage Bot"
          actions={[]}
          setButton={() => undefined}
        />
      </ServiceRow>,
    );

    expect(screen.getByRole("status").textContent).toContain(
      "Discord needs attention",
    );
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More for Discord" }));
    expect(
      within(screen.getByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Resume in Discord"]);
    await user.click(
      screen.getByRole("menuitem", { name: "Resume in Discord" }),
    );
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("lists the actions in order, with a separator before the destructive one", async () => {
    const user = userEvent.setup();
    renderActions(actions().list);

    await user.click(screen.getByRole("button", { name: "More for Telegram" }));

    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    const separator = within(menu).getByRole("separator");
    expect(items.map((item) => item.textContent)).toEqual([
      "Rename",
      "Reconnect",
      "Disconnect",
    ]);
    expect(Array.from(menu.children)).toEqual([
      items[0],
      items[1],
      separator,
      items[2],
    ]);
  });

  it("calls the chosen action once and ignores a disabled one", async () => {
    const user = userEvent.setup();
    const { list, rename, reconnect, disconnect } = actions();
    renderActions(list);
    await user.click(screen.getByRole("button", { name: "More for Telegram" }));

    await user.click(screen.getByRole("menuitem", { name: "Reconnect" }));
    expect(reconnect).not.toHaveBeenCalled();

    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    expect(rename).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("returns focus to its button after an action that opens nothing", async () => {
    const user = userEvent.setup();
    renderActions(actions().list);
    const more = screen.getByRole("button", { name: "More for Telegram" });
    await user.click(more);

    await user.click(screen.getByRole("menuitem", { name: "Rename" }));

    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});

describe("ServiceRowActions on a phone", () => {
  beforeEach(() => setWidth(PHONE_WIDTH));
  afterEach(() => setWidth(DESKTOP_WIDTH));

  it("opens a sheet naming the service and the handle", async () => {
    const user = userEvent.setup();
    renderActions(actions().list);

    await user.click(screen.getByRole("button", { name: "More for Telegram" }));

    expect(
      screen.queryByRole("dialog", { name: /Telegram\s*@triage_bot/ }),
    ).not.toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on a choice, calls it once and returns focus to its button", async () => {
    const user = userEvent.setup();
    const { list, rename, reconnect } = actions();
    renderActions(list);
    const more = screen.getByRole("button", { name: "More for Telegram" });
    await user.click(more);
    const sheet = screen.getByRole("dialog");

    await user.click(within(sheet).getByRole("button", { name: "Reconnect" }));
    expect(reconnect).not.toHaveBeenCalled();
    await user.click(within(sheet).getByRole("button", { name: "Rename" }));

    expect(rename).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("returns focus to its button when dismissed", async () => {
    const user = userEvent.setup();
    renderActions(actions().list);
    const more = screen.getByRole("button", { name: "More for Telegram" });
    await user.click(more);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});

describe("ServiceRowButton", () => {
  it("opens a menu as its trigger", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <ServiceRowButton quiet={false}>Connect</ServiceRowButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>With a token</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(
      screen.getByRole("menuitem", { name: "With a token" }),
    ).not.toBeNull();
  });
});

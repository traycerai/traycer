import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { assertSettingsSearchTargets } from "@/components/settings/__tests__/settings-search-targets";
import { OpeningBehaviorPanel } from "@/components/settings/panels/opening-behavior-panel";
import { altLabel, modLabel, shiftLabel } from "@/lib/keybindings/platform";
import { setMobileApp } from "@/lib/mobile-app";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings > Opening behavior. Every row here is one enum select over one
 * settings-store field, so what is worth pinning is the wiring: the control
 * writes the value the store reads back, the per-type rows exist only while
 * their default asks for them, and each select's spoken name is its visible
 * label verbatim - the option copy names a DESTINATION ("In a new split"),
 * which only reads correctly under a control the user can find by that name.
 */

const DEFAULT_INNER_WIDTH = window.innerWidth;

afterEach(() => {
  cleanup();
  setMobileApp(false);
  window.innerWidth = DEFAULT_INNER_WIDTH;
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
});

/** Radix's select: open with the keyboard, then commit the named option. */
function choose(control: string, option: string): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name: control }), {
    key: "ArrowDown",
  });
  const item = screen.getByRole("option", { name: option });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

describe("<OpeningBehaviorPanel /> links", () => {
  it("writes the link default", () => {
    render(<OpeningBehaviorPanel />);

    choose("Open links", "In default browser");

    expect(useSettingsStore.getState().linkOpen.default).toBe("external");
  });

  it("hides the per-type rows until the default asks for them", () => {
    render(<OpeningBehaviorPanel />);

    expect(screen.queryByRole("combobox", { name: "Markdown" })).toBeNull();

    choose("Open links", "Per link type");

    expect(screen.getByRole("combobox", { name: "Markdown" })).not.toBeNull();
  });

  it("writes each of the four kinds independently", () => {
    useSettingsStore.setState({
      linkOpen: {
        default: "per-kind",
        markdown: "in-app",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
    });
    render(<OpeningBehaviorPanel />);

    choose("Markdown", "In default browser");
    choose("Terminal", "In default browser");
    choose("GitHub", "In default browser");
    choose("Images", "In default browser");

    expect(useSettingsStore.getState().linkOpen).toEqual({
      default: "per-kind",
      markdown: "external",
      terminal: "external",
      github: "external",
      image: "external",
    });
  });
});

describe("<OpeningBehaviorPanel /> tile placement", () => {
  it("writes the placement default and drops the per-type rows with it", () => {
    render(<OpeningBehaviorPanel />);

    choose("Open new tiles", "In a new split");

    expect(useSettingsStore.getState().tilePlacement.default).toBe("split");
    expect(
      screen.queryByRole("combobox", { name: "Files, diffs & artifacts" }),
    ).toBeNull();
  });

  it("writes the content and conversation types", () => {
    render(<OpeningBehaviorPanel />);

    choose("Files, diffs & artifacts", "In a new split");
    choose("Agents & terminals", "In a new split");

    const placement = useSettingsStore.getState().tilePlacement;
    expect(placement.content).toBe("split");
    expect(placement.conversation).toBe("split");
  });

  // Picture in picture is a browser-only placement: only "Browser tabs" has it.
  it("offers no picture-in-picture option for new tiles", () => {
    render(<OpeningBehaviorPanel />);

    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Open new tiles" }),
      { key: "ArrowDown" },
    );

    expect(
      screen.queryByRole("option", { name: "Picture in picture" }),
    ).toBeNull();
  });

  it("seeds the other categories from the shared default when browser tabs differ", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "split",
        content: "split",
        conversation: "split",
        browser: "split",
        sideChat: "split",
      },
    });
    render(<OpeningBehaviorPanel />);

    choose("Browser tabs", "Picture in picture");

    expect(useSettingsStore.getState().tilePlacement).toEqual({
      default: "per-category",
      browser: "pip",
      content: "split",
      conversation: "split",
      sideChat: "split",
    });
  });

  it("writes only the browser field once already per-category", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "per-category",
        content: "tab",
        conversation: "split",
        browser: "tab",
        sideChat: "split",
      },
    });
    render(<OpeningBehaviorPanel />);

    choose("Browser tabs", "In a new split");

    expect(useSettingsStore.getState().tilePlacement).toEqual({
      default: "per-category",
      content: "tab",
      conversation: "split",
      browser: "split",
      sideChat: "split",
    });
  });

  it("says why the choice is moot on a single-tile viewport", () => {
    window.innerWidth = 480;
    render(<OpeningBehaviorPanel />);

    // The note is the ROW's description (so it also names the control through
    // aria-describedby), not the amber hint reserved for something being wrong.
    const trigger = screen.getByRole("combobox", { name: "Open new tiles" });
    const describedBy = trigger.getAttribute("aria-describedby");
    if (describedBy === null) throw new Error("expected aria-describedby");
    expect(document.getElementById(describedBy)?.textContent).toBe(
      "Narrow windows show one tile at a time, so everything opens in this pane.",
    );
  });

  it("leaves the placement row undescribed on a normal viewport", () => {
    render(<OpeningBehaviorPanel />);

    expect(
      screen
        .getByRole("combobox", { name: "Open new tiles" })
        .getAttribute("aria-describedby"),
    ).toBeNull();
  });
});

describe("<OpeningBehaviorPanel /> side chats", () => {
  it("renders under per-category, alongside the other per-type rows", () => {
    render(<OpeningBehaviorPanel />);

    expect(
      screen.getByRole("combobox", { name: "Side conversations" }),
    ).not.toBeNull();
  });

  it("is absent when the default is flat rather than per-category", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "tab",
        content: "tab",
        conversation: "tab",
        browser: "split",
        sideChat: "split",
      },
    });
    render(<OpeningBehaviorPanel />);

    expect(
      screen.queryByRole("combobox", { name: "Side conversations" }),
    ).toBeNull();
  });

  it("writes the side-chat placement", () => {
    render(<OpeningBehaviorPanel />);

    choose("Side conversations", "In this pane");

    expect(useSettingsStore.getState().tilePlacement.sideChat).toBe("tab");
  });
});

describe("<OpeningBehaviorPanel /> modifier legend", () => {
  it("lists the four unconfigurable modifiers once, platform-aware", () => {
    render(<OpeningBehaviorPanel />);

    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(
      [
        `${modLabel()}-click a link`,
        `${altLabel()}-click a link`,
        `${shiftLabel()}-click a tile`,
        "Middle-click a tile",
      ],
    );
  });
});

describe("<OpeningBehaviorPanel /> search targets", () => {
  // Every row the index points at is unconditional here, and the per-type
  // rows it deliberately skips are hidden by default — so a default mount
  // must light each indexed anchor exactly once.
  it("matches the search index in the default shell", () => {
    const { container } = render(<OpeningBehaviorPanel />);

    assertSettingsSearchTargets(
      "opening-behavior",
      {
        runnerHost: null,
        featureSettings: null,
        mobileApp: false,
        phoneLayout: false,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackSetPiecesOffered: false,
        soundtrackOn: false,
      },
      container,
    );
  });

  // The Links group and the modifier legend hide in the installed app, where
  // every web link opens in the phone's own browser; tile placement stays.
  it("hides the Links group and modifier legend in the installed mobile app", () => {
    setMobileApp(true);
    render(<OpeningBehaviorPanel />);

    expect(screen.queryByRole("combobox", { name: "Open links" })).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Open new tiles" }),
    ).toBeDefined();
    expect(screen.queryByRole("term")).toBeNull();
  });
});

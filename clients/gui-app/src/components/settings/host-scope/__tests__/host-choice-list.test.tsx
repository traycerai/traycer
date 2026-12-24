import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import type { HostChoice } from "@/components/settings/host-scope/host-choice-model";
import {
  PickerPopover,
  PickerPopoverContent,
  PickerPopoverTrigger,
} from "@/components/home/pickers/picker-popover";
import { Button } from "@/components/ui/button";
import { HOVER_CARD_OPEN_DELAY_MS } from "@/components/ui/hover-card";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxWakeCost } from "@/lib/sandboxes/sandbox-wake-cost";

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));

function choice(
  overrides: Partial<HostChoice> & Pick<HostChoice, "hostId" | "name">,
): HostChoice {
  return {
    kind: "computer",
    ownerKey: "personal",
    ownerLabel: "Personal",
    ready: true,
    offline: false,
    local: false,
    inTask: false,
    disabled: false,
    immediate: false,
    detail: null,
    consequence: null,
    wakeTermsKey: null,
    ...overrides,
  };
}

function renderList(
  choices: readonly HostChoice[],
  selectedId: string | null,
  renderRow: ((row: HostChoice) => ReactNode) | null,
  footer: ReactNode,
) {
  const onChoose = vi.fn();
  const onDismiss = vi.fn();
  const element = (nextChoices: readonly HostChoice[]) => (
    <HostChoiceList
      choices={nextChoices}
      selectedId={selectedId}
      recentIds={[]}
      heading="Choose a host"
      alwaysShowSearch
      onChoose={onChoose}
      onDismiss={onDismiss}
      renderRow={renderRow}
      footer={footer}
      refreshControl={null}
    />
  );
  const view = render(element(choices));
  return {
    ...view,
    onChoose,
    onDismiss,
    rerenderChoices: (nextChoices: readonly HostChoice[]) =>
      view.rerender(element(nextChoices)),
  };
}

function row(id: string): HTMLElement {
  return screen.getByTestId(`settings-host-switcher-option-${id}`);
}

function infoButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Details for ${name}` });
}

function infoCard(name: string): HTMLElement {
  return screen.getByRole("dialog", { name: `Details for ${name}` });
}

function markWakeOverflow(id: string): void {
  const wake = row(id).querySelector<HTMLElement>("[data-host-wake]");
  if (wake === null) throw new Error("Expected a structured wake label");
  Object.defineProperty(wake, "scrollWidth", {
    configurable: true,
    value: 160,
  });
  Object.defineProperty(wake, "clientWidth", {
    configurable: true,
    value: 64,
  });
}

function wakeReviewPanel(): HTMLElement {
  const panel = document.querySelector<HTMLElement>(
    '[role="status"][data-slot="host-choice-details"]',
  );
  if (panel === null) throw new Error("Expected the wake details panel");
  return panel;
}

function displayedHostIds(): string[] {
  return screen
    .getAllByRole("option")
    .map(
      (option) =>
        option
          .getAttribute("data-testid")
          ?.replace("settings-host-switcher-option-", "") ?? "",
    );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  viewport.phone = false;
});

function paidChoice(hostId: string, awakeMc: number | null): HostChoice {
  return choice({
    hostId,
    name: `Box ${hostId}`,
    kind: "sandbox",
    ready: false,
    sleeping: true,
    immediate: true,
    wakeTermsKey: `${hostId}:${awakeMc}`,
    wakeLabel: "Wake · Acme",
    wakeCue: "Wake",
    wakeOffer: sandboxWakeCost(
      sandboxSummaryFixture({
        id: `box-${hostId}`,
        hostId,
        priceMcPerHour:
          awakeMc === null ? null : { awakeMc, suspendedMc: 4, stoppedMc: 2 },
      }),
      { kind: "team", teamId: "t1", teamName: "Acme" },
    ),
  });
}

/** Moves the clock past the half second a price on screen takes to count. */
function seePrice(): void {
  vi.setSystemTime(Date.now() + 501);
}

function pointerPick(id: string): void {
  fireEvent.pointerDown(row(id), { pointerId: 1 });
  fireEvent.click(row(id), { detail: 1 });
}

function enterPick(): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
    key: "Enter",
  });
}

function offerPanel(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[role="status"][data-slot="host-choice-details"]',
  );
}

function priceLine(id: string): HTMLElement | null {
  return row(id).querySelector<HTMLElement>('[data-slot="host-choice-price"]');
}

const PICKS = [
  { via: "pointer", pick: () => pointerPick("a") },
  { via: "Enter", pick: enterPick },
];

function highlightFirst(): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
    key: "ArrowDown",
  });
}

describe("HostChoiceList paid wake", () => {
  it.each(PICKS)(
    "names the price on the row and wakes on one $via pick",
    ({ pick }) => {
      const { onChoose } = renderList([paidChoice("a", 120)], null, null, null);
      expect(priceLine("a")?.textContent).toBe(
        "$0.12 an hour while awake · uses Acme's credits",
      );
      highlightFirst();
      pick();
      expect(onChoose).toHaveBeenCalledExactlyOnceWith("a");
    },
  );

  it("starts nothing when the price changes under a held pointer, and names the new one", () => {
    const { onChoose, rerenderChoices } = renderList(
      [paidChoice("a", 120)],
      null,
      null,
      null,
    );
    fireEvent.pointerDown(row("a"), { pointerId: 1 });
    rerenderChoices([paidChoice("a", 450)]);
    fireEvent.click(row("a"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    expect(priceLine("a")?.textContent).toContain("$0.45 an hour while awake");
  });

  it.each(PICKS)(
    "says an unknown price is unknown on the first $via pick and chooses on a later one",
    ({ pick }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { onChoose } = renderList(
        [paidChoice("a", null)],
        null,
        null,
        null,
      );
      expect(priceLine("a")).toBeNull();
      highlightFirst();
      pick();
      expect(onChoose).not.toHaveBeenCalled();
      expect(offerPanel()?.textContent).toBe(
        "Box a" +
          "This starts a paid sandbox that uses Acme's credits. Its price isn't known here." +
          "Nothing has started. Press again to start it anyway.",
      );
      seePrice();
      pick();
      expect(onChoose).toHaveBeenCalledExactlyOnceWith("a");
    },
  );

  it("chooses nothing on a double click where the price is unknown", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { onChoose } = renderList([paidChoice("a", null)], null, null, null);
    pointerPick("a");
    fireEvent.pointerDown(row("a"), { pointerId: 1 });
    fireEvent.click(row("a"), { detail: 2 });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it.each([
    {
      who: "a free pod",
      phone: false,
      picked: { ...paidChoice("a", 120), wakeOffer: null },
    },
    { who: "a phone", phone: true, picked: paidChoice("a", 120) },
  ])("names no price and chooses on one pick for $who", ({ phone, picked }) => {
    viewport.phone = phone;
    const { onChoose } = renderList([picked], null, null, null);
    expect(priceLine("a")).toBeNull();
    pointerPick("a");
    expect(onChoose).toHaveBeenCalledExactlyOnceWith("a");
  });
});

describe("HostChoiceList", () => {
  it("lets keyboard users inspect a disabled exact result before choosing a distinct match", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "linux",
          name: "Linux",
          disabled: true,
          compactLabel: "Frozen",
          detail: "Frozen while its owner reviews access",
        }),
        choice({ hostId: "linux-runner", name: "Linux runner" }),
        choice({ hostId: "air", name: "Air" }),
      ],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    expect(row("linux").getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(row("linux").id);
    expect(row("linux").getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    const card = infoCard("Linux");
    expect(card.getAttribute("data-slot")).toBe("host-choice-card");
    const descriptionId = input.getAttribute("aria-describedby");
    if (descriptionId === null)
      throw new Error("Expected the search to reference the host details");
    const description = document.getElementById(descriptionId);
    expect(description?.textContent).toContain(
      "Frozen while its owner reviews access",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      row("linux-runner").id,
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-runner");
  });

  it("keeps Enter inert when a sole disabled result refreshes to enabled until a fresh arrow choice", () => {
    const initial = choice({
      hostId: "linux",
      name: "Linux workstation",
      disabled: true,
      compactLabel: "Frozen",
      detail: "Frozen while its owner reviews access",
    });
    const { onChoose, rerenderChoices } = renderList(
      [initial],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    const clippedName = row("linux").querySelector<HTMLElement>(
      '[data-slot="host-choice-name"]',
    );
    if (clippedName === null)
      throw new Error("Expected the disabled host name");
    Object.defineProperty(clippedName, "scrollWidth", {
      configurable: true,
      value: 160,
    });
    Object.defineProperty(clippedName, "clientWidth", {
      configurable: true,
      value: 64,
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(row("linux").id);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(infoCard("Linux workstation").textContent).toContain(
      "Frozen while its owner reviews access",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();

    rerenderChoices([
      {
        ...initial,
        disabled: false,
        detail: "Owner restored access",
        compactLabel: null,
      },
    ]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux");
  });

  it("keeps distinct owner filters when a generated caption matches a real team name", () => {
    const choices = [
      ["a", "Core", "Box"],
      ["b", "Core", "Lab"],
      ["c", "Core · Box", "Studio"],
      ["d", "Core · Box (1)", "Runner"],
      ["e", "All owners", "Server"],
    ].map(([hostId, ownerLabel, name]) =>
      choice({ hostId, name, ownerKey: `team:${hostId}`, ownerLabel }),
    );
    const { rerenderChoices } = renderList(choices, null, null, null);
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    const filter = screen.getByRole("combobox", { name: "Filter by owner" });
    fireEvent.click(filter);
    expect(screen.getByRole("option", { name: "Core · Lab" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Core · Box (1)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Core · Box (2)" }));
    expect(displayedHostIds()).toEqual(["a"]);

    rerenderChoices(choices.toReversed());
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole("option", { name: "Core · Box (3)" }));
    expect(displayedHostIds()).toEqual(["c"]);
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole("option", { name: "All owners (1)" }));
    expect(displayedHostIds()).toEqual(["e"]);
    fireEvent.click(filter);
    fireEvent.click(screen.getByRole("option", { name: "All owners" }));
    expect(displayedHostIds()).toHaveLength(choices.length);
  });

  it("does not let bare Enter choose between same-named owners; owner and type filters survive search and clearing", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "personal-copy",
          name: "API smoke test",
          kind: "sandbox",
          ownerKey: "user:u1",
          ownerLabel: "Personal",
        }),
        choice({
          hostId: "team-copy",
          name: "API smoke test",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "linux",
          name: "Linux",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "team-extra-a",
          name: "Build A",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
        choice({
          hostId: "team-extra-b",
          name: "Build B",
          kind: "sandbox",
          ownerKey: "team:t1",
          ownerLabel: "testteam",
        }),
      ],
      null,
      null,
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(screen.getByRole("button", { name: "Sandboxes" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Filter by owner" }));
    fireEvent.click(screen.getByRole("option", { name: "testteam" }));
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "API smoke test" } });
    expect(
      screen.queryByTestId("settings-host-switcher-option-personal-copy"),
    ).not.toBeTruthy();
    expect(
      screen.getByRole("option", { name: /API smoke test testteam/ }),
    ).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("team-copy");
    fireEvent.change(input, { target: { value: "" } });
    expect(
      screen.queryByTestId("settings-host-switcher-option-personal-copy"),
    ).not.toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Sandboxes" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("combobox", { name: "Filter by owner" }));
    fireEvent.click(screen.getByRole("option", { name: "All owners" }));
    fireEvent.change(input, { target: { value: "API smoke test" } });
    expect(
      screen.getAllByRole("option", { name: /API smoke test/ }),
    ).toHaveLength(2);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("shows one inline cue while preserving accessible identity, wake terms, and supplementary detail", () => {
    const paid = choice({
      hostId: "paid",
      name: "Build box",
      kind: "sandbox",
      ownerLabel: "Acme",
      ready: false,
      sleeping: true,
      immediate: true,
      compactLabel: "Suspended",
      wakeLabel: "Wake · $0.12/h · Acme",
      wakeCue: "Wake",
      detail: "Acme · Sandbox · Suspended",
      consequence:
        "Wakes on selection · $0.12 an hour while awake · uses Acme's credits",
    });
    const quiet = choice({
      hostId: "quiet",
      name: "This computer",
      local: true,
      compactLabel: null,
    });
    const offline = choice({
      hostId: "offline-fallback",
      name: "Offline Mac",
      offline: true,
      ready: false,
    });
    const disabled = choice({
      hostId: "disabled-fallback",
      name: "Blocked Mac",
      disabled: true,
    });
    render(
      <HostChoiceList
        choices={[paid, quiet, offline, disabled]}
        selectedId="paid"
        recentIds={[]}
        heading="Choose a host"
        alwaysShowSearch
        onChoose={() => undefined}
        onDismiss={() => undefined}
        renderRow={null}
        getRowDetails={(item) =>
          item.hostId === "paid" ? "Alpha production workspace" : null
        }
        footer={null}
        refreshControl={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));

    expect(
      row("paid").querySelectorAll('[data-slot="host-choice-cue"]'),
    ).toHaveLength(1);
    expect(row("paid").querySelector("[data-host-wake]")?.textContent).toBe(
      "Wake",
    );
    expect(
      screen.getByRole("option", {
        name: /Build box.*Wakes on selection.*uses Acme's credits.*Alpha production workspace/,
      }),
    ).toBe(row("paid"));
    expect(
      row("paid").querySelector('[data-slot="host-choice-description"]')
        ?.textContent,
    ).toContain(
      "Acme · Sandbox · Suspended · Wakes on selection · $0.12 an hour while awake · uses Acme's credits · Alpha production workspace",
    );
    expect(row("paid").querySelector(".lucide-check")).not.toBeNull();
    expect(
      row("quiet").querySelector('[data-slot="host-choice-cue"]'),
    ).toBeNull();
    expect(row("quiet").querySelector(".lucide-check")).toBeNull();
    expect(
      row("offline-fallback").querySelector('[data-slot="host-choice-cue"]')
        ?.textContent,
    ).toBe("Offline");
    expect(
      row("disabled-fallback").querySelector('[data-slot="host-choice-cue"]')
        ?.textContent,
    ).toBe("Unavailable");
  });

  it("requires a second choice for overflowing paid wake terms, resets switched review, and invalidates changed terms", () => {
    const first = choice({
      hostId: "paid-a",
      name: "Build box A",
      kind: "sandbox",
      ready: false,
      sleeping: true,
      immediate: true,
      wakeTermsKey: "old-a",
      wakeLabel: "Wake · $0.12/h · Your credits",
      detail: "Personal · Sandbox · Suspended",
      consequence:
        "Wakes on selection · $0.12 an hour while awake · uses your credits",
    });
    const second = choice({
      hostId: "paid-b",
      name: "Build box B",
      kind: "sandbox",
      ready: false,
      sleeping: true,
      immediate: true,
      wakeTermsKey: "old-b",
      wakeLabel: "Wake · $0.30/h · Acme",
      detail: "Acme · Sandbox · Suspended",
      consequence:
        "Wakes on selection · $0.30 an hour while awake · uses Acme's credits",
    });
    const { onChoose, rerenderChoices } = renderList(
      [first, second],
      null,
      null,
      null,
    );
    markWakeOverflow("paid-a");
    fireEvent.click(row("paid-a"));
    expect(onChoose).not.toHaveBeenCalled();
    const firstPanel = wakeReviewPanel();
    expect(firstPanel.textContent).toContain("Wake · $0.12/h · Your credits");
    expect(firstPanel.textContent).toContain(first.name);
    firstPanel.scrollTop = 48;

    markWakeOverflow("paid-b");
    fireEvent.pointerDown(row("paid-b"), { pointerId: 1 });
    fireEvent.click(row("paid-b"), { detail: 1 });
    expect(wakeReviewPanel().textContent).toContain("Wake · $0.30/h · Acme");
    expect(wakeReviewPanel().textContent).toContain(second.name);
    expect(wakeReviewPanel().scrollTop).toBe(0);
    expect(row("paid-b").getAttribute("data-reviewing")).toBe("true");

    const repriced = {
      ...second,
      wakeTermsKey: "new-b",
      wakeLabel: "Wake · $0.45/h · Acme",
      consequence:
        "Wakes on selection · $0.45 an hour while awake · uses Acme's credits",
    };
    rerenderChoices([first, repriced]);
    expect(
      document.querySelector(
        '[role="status"][data-slot="host-choice-details"]',
      ),
    ).toBeNull();
    markWakeOverflow("paid-b");
    fireEvent.click(row("paid-b"));
    expect(onChoose).not.toHaveBeenCalled();
    expect(wakeReviewPanel().textContent).toContain("Wake · $0.45/h · Acme");
    expect(wakeReviewPanel().textContent).toContain(repriced.name);
    fireEvent.click(row("paid-b"));
    expect(onChoose).toHaveBeenCalledWith("paid-b");
  });

  it("does not let a wake-on-switch Sweep consequence force a second choice", () => {
    const offlineSweep = choice({
      hostId: "offline-sweep",
      name: "Sweep host",
      offline: true,
      ready: false,
      immediate: true,
      consequence: "Sweep may wait for this computer to reconnect",
      wakeLabel: null,
    });
    const { onChoose } = renderList(
      [choice({ hostId: "ready", name: "Ready Mac" }), offlineSweep],
      null,
      null,
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));

    expect(
      row("offline-sweep").querySelector('[data-slot="host-choice-cue"]')
        ?.textContent,
    ).toBe("Offline");
    fireEvent.click(row("offline-sweep"));
    expect(onChoose).toHaveBeenCalledWith("offline-sweep");
    expect(
      document.querySelector(
        '[role="status"][data-slot="host-choice-details"]',
      ),
    ).toBeNull();
  });

  it("does not choose a keyboard highlight after a pointer reviews another overflowing wake row", () => {
    const keyboard = choice({
      hostId: "keyboard-a",
      name: "Build box A",
      kind: "sandbox",
      ready: false,
      sleeping: true,
      immediate: true,
      wakeTermsKey: "a",
      wakeLabel: "Wake · $0.12/h · Your credits",
      detail: "Personal · Sandbox · Suspended",
      consequence:
        "Wakes on selection · $0.12 an hour while awake · uses your credits",
    });
    const pointer = choice({
      hostId: "pointer-b",
      name: "Build box B",
      kind: "sandbox",
      ready: false,
      sleeping: true,
      immediate: true,
      wakeTermsKey: "b",
      wakeLabel: "Wake · $0.30/h · Acme",
      detail: "Acme · Sandbox · Suspended",
      consequence:
        "Wakes on selection · $0.30 an hour while awake · uses Acme's credits",
    });
    const { onChoose } = renderList([keyboard, pointer], null, null, null);
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    markWakeOverflow("pointer-b");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(
      row("keyboard-a").id,
    );

    fireEvent.pointerDown(row("pointer-b"), { pointerId: 2 });
    fireEvent.click(row("pointer-b"), { detail: 1 });
    expect(wakeReviewPanel().textContent).toContain("Wake · $0.30/h · Acme");
    expect(wakeReviewPanel().textContent).toContain(pointer.name);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("adds Local only when another permitted computer exists, including unavailable computers", () => {
    const local = choice({
      hostId: "local",
      name: "Pro",
      local: true,
      compactLabel: "This computer",
    });
    const sandbox = choice({
      hostId: "sandbox",
      name: "Build box",
      kind: "sandbox",
    });
    const unavailableComputer = choice({
      hostId: "unavailable",
      name: "Old Mac",
      ready: false,
      disabled: true,
      offline: true,
    });
    const { rerenderChoices } = renderList([local], "local", null, null);

    expect(
      row("local").querySelector('[data-slot="host-choice-local"]'),
    ).toBeNull();
    rerenderChoices([local, sandbox]);
    expect(
      row("local").querySelector('[data-slot="host-choice-local"]'),
    ).toBeNull();

    rerenderChoices([local, sandbox, unavailableComputer]);
    expect(
      row("local").querySelector('[data-slot="host-choice-local"]')
        ?.textContent,
    ).toBe("Local");
    expect(
      row("local").querySelector('[data-slot="host-choice-cue"]'),
    ).toBeNull();
    expect(screen.getByRole("option", { name: /Pro.*This computer/ })).toBe(
      row("local"),
    );
  });

  it("opens host details after 500 ms over the info icon only and keeps the card open while crossing into it", () => {
    vi.useFakeTimers();
    const { onChoose } = renderList(
      [choice({ hostId: "host", name: "Work Mac", detail: "Remote · Online" })],
      null,
      null,
      null,
    );

    fireEvent.pointerEnter(row("host"), { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS);
    });
    expect(
      screen.queryByRole("dialog", { name: "Details for Work Mac" }),
    ).toBeNull();

    const icon = infoButton("Work Mac");
    fireEvent.pointerEnter(icon, {
      pointerType: "mouse",
      clientX: 20,
      clientY: 30,
    });
    act(() => {
      vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS - 1);
    });
    expect(
      screen.queryByRole("dialog", { name: "Details for Work Mac" }),
    ).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const card = infoCard("Work Mac");
    expect(card.getAttribute("data-slot")).toBe("host-choice-card");
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.pointerLeave(icon, {
      pointerType: "mouse",
      clientX: 20,
      clientY: 30,
    });
    fireEvent.pointerEnter(card, {
      pointerType: "mouse",
      clientX: 34,
      clientY: 35,
    });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(infoCard("Work Mac")).toBe(card);

    fireEvent.pointerLeave(card, {
      pointerType: "mouse",
      clientX: 360,
      clientY: 35,
    });
    act(() => {
      vi.advanceTimersByTime(149);
    });
    expect(
      screen.queryByRole("dialog", { name: "Details for Work Mac" }),
    ).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(
      screen.queryByRole("dialog", { name: "Details for Work Mac" }),
    ).toBeNull();
  });

  it("keeps info controls out of row tab order and inspection of B clears A's Enter intent", () => {
    const { onChoose } = renderList(
      [
        choice({ hostId: "host-a", name: "Build box A" }),
        choice({ hostId: "host-b", name: "Build box B" }),
      ],
      null,
      null,
      null,
    );
    const detailsButtons = screen.getAllByRole("button", {
      name: /^Details for /,
    });
    expect(detailsButtons.map((button) => button.tabIndex)).toEqual([-1, -1]);
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(row("host-a").id);

    fireEvent.pointerEnter(row("host-a"), { pointerType: "mouse" });
    fireEvent.click(infoButton("Build box B"));
    expect(infoCard("Build box B")).toBeTruthy();
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("opens disabled host details with ArrowRight and gives Escape to the card before the picker", () => {
    const { onChoose, onDismiss } = renderList(
      [
        choice({
          hostId: "blocked",
          name: "Offline Mac",
          disabled: true,
          offline: true,
          ready: false,
          compactLabel: "Offline",
          detail: "Offline · Last seen yesterday",
        }),
      ],
      "blocked",
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(row("blocked").id);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    const card = infoCard("Offline Mac");
    expect(card.getAttribute("data-slot")).toBe("host-choice-card");
    expect(card.textContent).toContain("Offline Mac");
    expect(card.textContent).toContain("Last seen yesterday");
    const descriptionId = input.getAttribute("aria-describedby");
    if (descriptionId === null)
      throw new Error("Expected the search to reference host facts");
    expect(document.getElementById(descriptionId)?.textContent).toContain(
      "Last seen yesterday",
    );
    expect(row("blocked").getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Details for Offline Mac" }),
    ).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("pages through the open facts and dismisses inspection on Tab or window blur", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "facts",
          name: "Build Mac",
          detail: "Remote · Online",
        }),
      ],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowRight" });
    const card = infoCard("Build Mac");
    Object.defineProperty(card, "clientHeight", {
      configurable: true,
      value: 100,
    });
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(card.scrollTop).toBe(90);
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(card.scrollTop).toBe(0);
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Tab" });
    expect(
      screen.queryByRole("dialog", { name: "Details for Build Mac" }),
    ).toBeNull();
    fireEvent.click(infoButton("Build Mac"));
    fireEvent.blur(window);
    expect(
      screen.queryByRole("dialog", { name: "Details for Build Mac" }),
    ).toBeNull();
  });

  it("updates live facts, resets scroll when the inspected host changes, and cancels a removed hover target", () => {
    vi.useFakeTimers();
    const first = choice({
      hostId: "host-a",
      name: "Build Mac A",
      detail: "Host fact · Original A",
    });
    const second = choice({
      hostId: "host-b",
      name: "Build Mac B",
      detail: "Host fact · Original B",
    });
    const { onChoose, rerenderChoices } = renderList(
      [first, second],
      null,
      null,
      null,
    );

    fireEvent.click(infoButton("Build Mac A"));
    const firstCard = infoCard("Build Mac A");
    firstCard.scrollTop = 37;
    fireEvent.click(infoButton("Build Mac B"));
    const secondCard = infoCard("Build Mac B");
    expect(secondCard.scrollTop).toBe(0);
    expect(secondCard.getAttribute("data-slot")).toBe("host-choice-card");

    const updated = { ...second, detail: "Host fact · Updated B" };
    rerenderChoices([first, updated]);
    expect(infoCard("Build Mac B").textContent).toContain("Updated B");
    rerenderChoices([
      {
        ...updated,
        ownerKey: "team:replacement",
        ownerLabel: "Replacement team",
      },
    ]);
    expect(
      screen.queryByRole("dialog", { name: "Details for Build Mac B" }),
    ).toBeNull();

    fireEvent.pointerEnter(infoButton("Build Mac B"), { pointerType: "mouse" });
    rerenderChoices([]);
    act(() => {
      vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("lets touch toggle details without choosing the host", () => {
    const { onChoose } = renderList(
      [choice({ hostId: "touch", name: "Touch Mac" })],
      null,
      null,
      null,
    );
    const trigger = infoButton("Touch Mac");
    fireEvent.pointerDown(trigger, { pointerId: 1, pointerType: "touch" });
    fireEvent.click(trigger, { detail: 1 });
    expect(infoCard("Touch Mac")).toBeTruthy();
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.pointerDown(trigger, { pointerId: 1, pointerType: "touch" });
    fireEvent.click(trigger, { detail: 1 });
    expect(
      screen.queryByRole("dialog", { name: "Details for Touch Mac" }),
    ).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("keeps selected identity separate from the highlighted row, and leaves Browse and footer reachable", () => {
    const onManage = vi.fn();
    const { onChoose } = renderList(
      [
        choice({ hostId: "selected", name: "Selected", local: true }),
        choice({ hostId: "other", name: "A Other" }),
        ...["c", "d", "e"].map((id) =>
          choice({ hostId: id, name: `Host ${id}` }),
        ),
      ],
      "selected",
      (item) => (
        <span data-testid={`custom-${item.hostId}`}>{item.name} custom</span>
      ),
      <Button type="button" onClick={onManage}>
        Manage hosts
      </Button>,
    );
    expect(
      screen
        .getByRole("option", { name: /Selected custom/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(row("other").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /Browse all hosts/ }));
    fireEvent.click(screen.getByRole("button", { name: "Manage hosts" }));
    expect(onManage).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to shortlist" }));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
      key: "ArrowDown",
    });
    expect(row("other").getAttribute("aria-selected")).toBe("false");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search hosts" }), {
      key: "Enter",
    });
    expect(onChoose).toHaveBeenCalledWith("other");
  });

  it("invalidates a keyboard gesture when its ID, eligibility, or wake terms change and accepts a fresh gesture", () => {
    const initial = choice({
      hostId: "sandbox",
      name: "Sandbox",
      kind: "sandbox",
      immediate: false,
      wakeTermsKey: "awake",
    });
    const { onChoose, rerenderChoices } = renderList(
      [initial],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    rerenderChoices([
      { ...initial, hostId: "replacement", name: "Replacement" },
    ]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    rerenderChoices([{ ...initial, disabled: true }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();

    rerenderChoices([{ ...initial, wakeTermsKey: "new-price-or-wake" }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    rerenderChoices([{ ...initial, wakeTermsKey: "changed-again" }]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "ArrowDown" },
    );
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Enter" },
    );
    expect(onChoose).toHaveBeenCalledWith("sandbox");
  });

  it("accepts the first synthesized click after touch cancellation and still rejects canceled pointer clicks", () => {
    const { onChoose } = renderList(
      [
        choice({ hostId: "blocked", name: "Blocked", disabled: true }),
        choice({ hostId: "air", name: "Air" }),
        choice({ hostId: "pro", name: "Pro" }),
      ],
      "blocked",
      null,
      null,
    );

    const touch = { pointerId: 1, pointerType: "touch" };
    fireEvent.pointerDown(row("air"), touch);
    fireEvent.pointerCancel(row("air"), touch);
    fireEvent.click(row("pro"), { detail: 0 });

    fireEvent.pointerDown(row("air"), touch);
    fireEvent.pointerCancel(row("air"), touch);
    fireEvent.click(row("air"), { detail: 1 });
    fireEvent.click(row("blocked"), { detail: 0 });
    expect(onChoose.mock.calls).toEqual([["pro"]]);
  });

  it("invalidates pointer-down after eligibility or wake-term refresh and permits a new pointer gesture", () => {
    const initial = choice({
      hostId: "sandbox",
      name: "Sandbox",
      kind: "sandbox",
      wakeTermsKey: "old",
    });
    const { onChoose, rerenderChoices } = renderList(
      [initial],
      null,
      null,
      null,
    );
    fireEvent.pointerDown(row("sandbox"), { pointerId: 1 });
    const replacement = {
      ...initial,
      hostId: "replacement",
      name: "Replacement",
    };
    rerenderChoices([replacement]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 2 });
    rerenderChoices([{ ...replacement, disabled: true }]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 3 });
    rerenderChoices([{ ...replacement, wakeTermsKey: "new" }]);
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.pointerDown(row("replacement"), { pointerId: 4 });
    fireEvent.click(row("replacement"), { detail: 1 });
    expect(onChoose).toHaveBeenCalledWith("replacement");
  });

  it("blocks bare Enter for the sole billable result and ignores Enter used to confirm IME composition", () => {
    const { onChoose } = renderList(
      [
        choice({
          hostId: "linux-sandbox",
          name: "Linux sandbox",
          kind: "sandbox",
          ready: false,
          sleeping: true,
          immediate: true,
          consequence: "Selecting may wake this sandbox at $0.04/hour.",
        }),
        choice({ hostId: "air", name: "Air" }),
      ],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    expect(row("linux-sandbox").textContent).toContain("$0.04/hour");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-sandbox");
  });

  it("does not let a refreshed sole match replace the result the person typed", () => {
    const original = choice({ hostId: "linux-original", name: "Linux" });
    const replacement = choice({ hostId: "linux-replacement", name: "Linux" });
    const { onChoose, rerenderChoices } = renderList(
      [original, choice({ hostId: "air", name: "Air" })],
      null,
      null,
      null,
    );
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "Linux" } });
    rerenderChoices([replacement, choice({ hostId: "air", name: "Air" })]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("linux-replacement");
  });

  it("starts compact and preserves keyboard focus when a refresh drops the fifth host", () => {
    const onChoose = vi.fn();
    const hosts = ["A", "B", "C", "D", "E"].map((name) =>
      choice({ hostId: name, name }),
    );
    const picker = (choices: readonly HostChoice[]) => (
      <HostChoiceList
        choices={choices}
        selectedId={null}
        recentIds={[]}
        heading="Choose a host"
        alwaysShowSearch={false}
        onChoose={onChoose}
        onDismiss={vi.fn()}
        renderRow={null}
        footer={null}
        refreshControl={null}
      />
    );
    const four = hosts.slice(0, 4);
    const view = render(picker(four));
    expect(screen.queryByRole("combobox", { name: "Search hosts" })).toBeNull();
    view.rerender(picker(hosts));
    const input = screen.getByRole("combobox", { name: "Search hosts" });
    act(() => input.focus());

    view.rerender(picker(four));
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("A");
  });

  it("pins refreshed rows in their opening order, removes revoked hosts, then ranks fresh data on reopen", () => {
    const alpha = choice({ hostId: "a", name: "Alpha" });
    const beta = choice({ hostId: "b", name: "Beta" });
    const charlie = choice({ hostId: "c", name: "Charlie" });
    const delta = choice({ hostId: "d", name: "Delta" });
    const echo = choice({ hostId: "e", name: "Echo" });
    const opening = [alpha, beta, charlie, delta, echo];
    const refreshed = [
      {
        ...alpha,
        ready: false,
        disabled: true,
        offline: true,
        detail: "Offline after refresh",
      },
      { ...beta, name: "Zulu" },
      charlie,
      delta,
      echo,
    ];
    function LivePicker() {
      const [open, setOpen] = useState(false);
      const [choices, setChoices] = useState(opening);
      const [selectedId, setSelectedId] = useState<string | null>(null);
      return (
        <>
          <PickerPopover open={open} onOpenChange={setOpen}>
            <PickerPopoverTrigger asChild>
              <Button>Open hosts</Button>
            </PickerPopoverTrigger>
            <PickerPopoverContent sheetTitle="Choose a host" layout="bare">
              <HostChoiceList
                choices={choices}
                selectedId={selectedId}
                recentIds={[]}
                heading="Choose a host"
                alwaysShowSearch
                onChoose={setSelectedId}
                onDismiss={() => setOpen(false)}
                renderRow={null}
                footer={null}
                refreshControl={null}
              />
            </PickerPopoverContent>
          </PickerPopover>
          <Button type="button" onClick={() => setChoices(refreshed)}>
            Refresh roster
          </Button>
          <Button
            type="button"
            onClick={() =>
              setChoices((current) =>
                current.filter((host) => host.hostId !== "a"),
              )
            }
          >
            Revoke Alpha
          </Button>
        </>
      );
    }
    render(<LivePicker />);
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    expect(displayedHostIds()).toEqual(["a", "b", "c", "d"]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh roster" }));
    expect(displayedHostIds()).toEqual(["a", "b", "c", "d"]);
    expect(row("a").getAttribute("aria-disabled")).toBe("true");
    expect(row("a").textContent).toContain("Offline after refresh");
    fireEvent.click(screen.getByRole("button", { name: "Revoke Alpha" }));
    expect(displayedHostIds()).toEqual(["b", "c", "d", "e"]);
    fireEvent.keyDown(
      screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" }),
      { key: "Escape" },
    );
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    expect(displayedHostIds()).toEqual(["c", "d", "e", "b"]);
  });

  it("Escape returns from search before dismissing, and the real Popover stays open on the first Escape", () => {
    const onChoose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <PickerPopover open={open} onOpenChange={setOpen}>
          <PickerPopoverTrigger asChild>
            <Button>Open hosts</Button>
          </PickerPopoverTrigger>
          <PickerPopoverContent sheetTitle="Choose a host" layout="bare">
            <HostChoiceList
              choices={[choice({ hostId: "air", name: "Air" })]}
              selectedId={null}
              recentIds={[]}
              heading="Choose a host"
              alwaysShowSearch
              onChoose={onChoose}
              onDismiss={() => setOpen(false)}
              renderRow={null}
              footer={null}
              refreshControl={null}
            />
          </PickerPopoverContent>
        </PickerPopover>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open hosts" }));
    const input = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search hosts",
    });
    fireEvent.change(input, { target: { value: "air" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    const trigger = screen.getByRole("button", { name: "Open hosts" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});

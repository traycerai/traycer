import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ProviderSwitcher,
  type ProviderSwitcherRow,
} from "@/components/settings/panels/provider-switcher";
import {
  listedProviderNames,
  openProviderName,
  openProviderSwitcher,
  pickProvider,
  providerOption,
} from "./provider-switcher-test-support";

afterEach(() => cleanup());

const ROWS: readonly ProviderSwitcherRow[] = [
  { providerId: "codex", enabled: true, subtitle: null },
  { providerId: "cursor", enabled: false, subtitle: "off" },
  { providerId: "claude-code", enabled: true, subtitle: "key" },
];

function renderSwitcher(statusFilter: boolean) {
  const onSelect = vi.fn();
  render(
    <ProviderSwitcher
      rows={ROWS}
      providerId="codex"
      onSelect={onSelect}
      statusFilter={statusFilter}
    />,
  );
  return { onSelect };
}

function search(query: string): void {
  openProviderSwitcher();
  fireEvent.change(screen.getByTestId("provider-rail-search-input"), {
    target: { value: query },
  });
}

describe("<ProviderSwitcher />", () => {
  it("lists every provider once opened, marking the current one", () => {
    renderSwitcher(true);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(openProviderName()).toBe("Codex");

    expect(listedProviderNames()).toEqual([
      "Codex",
      "Cursor off",
      "Claude Code key",
    ]);
    expect(providerOption("Codex").getAttribute("aria-current")).toBe("true");
    expect(providerOption("Cursor").getAttribute("aria-current")).toBeNull();
  });

  it("narrows the list by search without selecting anything", () => {
    const { onSelect } = renderSwitcher(true);

    search("cur");

    expect(listedProviderNames()).toEqual(["Cursor off"]);
    expect(openProviderName()).toBe("Codex");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("filters the list by enabled state, and says off only where that tells rows apart", () => {
    renderSwitcher(true);
    openProviderSwitcher();

    fireEvent.click(screen.getByRole("button", { name: "Disabled" }));
    expect(listedProviderNames()).toEqual(["Cursor"]);

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(listedProviderNames()).toContain("Cursor off");

    fireEvent.click(screen.getByRole("button", { name: "Enabled" }));
    expect(listedProviderNames()).toEqual(["Codex", "Claude Code key"]);
  });

  it("offers no enabled-state filter when the page turns it off", () => {
    renderSwitcher(false);
    openProviderSwitcher();

    expect(screen.queryByRole("group", { name: "Show providers" })).toBeNull();
  });

  it("selects the picked provider and closes the list", () => {
    const { onSelect } = renderSwitcher(true);

    pickProvider("Claude Code");

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude-code");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says nothing matched and restores the list on clear", () => {
    renderSwitcher(true);

    search("zzz");
    expect(listedProviderNames()).toEqual([]);
    expect(screen.getByText(/No providers match/)).toBeTruthy();

    // getByRole throws on a second one: the field drops its clear icon here.
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(listedProviderNames()).toHaveLength(ROWS.length);
  });

  it("keeps Enter and Space on a status button away from the list", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderSwitcher(true);
    await user.click(screen.getByTestId("provider-switcher"));
    await user.keyboard("c");

    const disabled = screen.getByRole("button", { name: "Disabled" });
    // Past the field's clear button, All and Enabled.
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(disabled);
    await user.keyboard("{Enter}");

    expect(disabled.getAttribute("aria-pressed")).toBe("true");
    expect(listedProviderNames()).toEqual(["Cursor"]);

    await user.tab({ shift: true });
    await user.keyboard(" ");

    expect(listedProviderNames()).toEqual(["Codex", "Claude Code key"]);
    expect(screen.getByRole("listbox", { name: "Providers" })).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("says no providers are left when a status filter alone empties the list", () => {
    render(
      <ProviderSwitcher
        rows={ROWS.filter((row) => row.enabled)}
        providerId="codex"
        onSelect={vi.fn()}
        statusFilter
      />,
    );
    openProviderSwitcher();

    fireEvent.click(screen.getByRole("button", { name: "Disabled" }));

    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toContain("0 providers");
  });

  it("counts what a search or a status filter left, and nothing otherwise", () => {
    renderSwitcher(true);
    openProviderSwitcher();
    const count = () =>
      screen
        .getAllByRole("status")
        .map((status) => status.textContent)
        .join("");
    expect(count()).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Enabled" }));
    expect(count()).toBe("2 providers");

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    const input = screen.getByTestId("provider-rail-search-input");
    fireEvent.change(input, { target: { value: "cur" } });
    expect(count()).toBe("1 provider");

    fireEvent.change(input, { target: { value: "zzz" } });
    expect(count()).not.toMatch(/\d/);
  });
});

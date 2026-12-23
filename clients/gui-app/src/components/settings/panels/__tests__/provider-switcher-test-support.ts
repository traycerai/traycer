import { fireEvent, screen, within } from "@testing-library/react";

/**
 * The switcher's list, opening it when it is shut. It stays open, so calling
 * this from inside `waitFor` does not keep toggling the popover. Rows are
 * queried with `hidden` because a dialog over the page hides it.
 */
export function openProviderSwitcher(): HTMLElement {
  const open = screen.queryByRole("listbox", {
    name: "Providers",
    hidden: true,
  });
  if (open !== null) return open;
  fireEvent.click(screen.getByTestId("provider-switcher"));
  return screen.getByRole("listbox", { name: "Providers", hidden: true });
}

export function closeProviderSwitcher(): void {
  if (
    screen.queryByRole("listbox", { name: "Providers", hidden: true }) === null
  ) {
    return;
  }
  fireEvent.click(screen.getByTestId("provider-switcher"));
}

export function providerOption(name: string | RegExp): HTMLElement {
  return within(openProviderSwitcher()).getByRole("option", {
    name: typeof name === "string" ? new RegExp(`^${name}`) : name,
    hidden: true,
  });
}

export function pickProvider(name: string | RegExp): void {
  fireEvent.click(providerOption(name));
}

/** The open provider's name, read off the switcher without opening it. */
export function openProviderName(): string {
  const label =
    screen.getByTestId("provider-switcher").getAttribute("aria-label") ?? "";
  return label.replace(/^Provider: /, "").split(", ")[0];
}

function rowTexts(option: HTMLElement): readonly string[] {
  return [
    ...option.querySelectorAll<HTMLElement>(
      ":scope > span:not([aria-hidden='true'])",
    ),
  ].map((span) => span.textContent.replace(/\s+/g, " ").trim());
}

/** A row's name and the state word beside it. */
export function providerPieces(name: string): {
  title: string;
  subtitle: string | null;
} {
  const texts = rowTexts(providerOption(name));
  return { title: texts[0], subtitle: texts.length < 2 ? null : texts[1] };
}

/** The listed rows in order, each as "<name>" or "<name> <state>". */
export function listedProviderNames(): readonly string[] {
  return within(openProviderSwitcher())
    .queryAllByRole("option", { hidden: true })
    .map((option) => rowTexts(option).join(" "));
}

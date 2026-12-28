import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { expect, onTestFinished } from "vitest";

/**
 * The Connectors list as a person finds it: a service is a tile until it is
 * connected or being connected, then a row. What a row offers is on the row or
 * in its "⋯". A scope is a row's own `li`; GitHub's accounts are rows inside
 * GitHub's.
 */

/** Wait for the list’s own reads. A test can still be holding Discord’s reply. */
export async function waitForConnectorList(): Promise<void> {
  await new Promise<void>((resolve) => {
    const check = (): void => {
      if (
        !document.querySelector(
          'section[aria-label="Connectors"][data-settled]',
        )
      )
        return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(check);
    onTestFinished(() => observer.disconnect());
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-settled"],
    });
    check();
  });
  screen.getByRole("region", { name: "Connectors" });
}

/** Every list item, of the closed part too; not what is behind a dialog. */
function listItems(): HTMLElement[] {
  return screen
    .queryAllByRole("listitem", { hidden: true })
    .filter((item) => item.closest("[aria-hidden=true]") === null);
}

/** Presses the switch for the part `item` is in, where that part is closed. */
function open(item: HTMLElement): void {
  const tab = item
    .closest("[role=tabpanel][hidden]")
    ?.getAttribute("aria-labelledby");
  if (tab === null || tab === undefined) return;
  const trigger = document.getElementById(tab);
  if (trigger !== null) fireEvent.mouseDown(trigger);
}

/** Everything of the list named `name`: its row, or its tile. */
export function connectorsNamed(name: string): HTMLElement[] {
  return listItems().filter(
    (item) =>
      item.dataset.connector !== undefined &&
      (tileName(item) ?? rowName(item)) === name,
  );
}

/** The row or tile named `name`, its part open. There must be exactly one. */
export function connectorNamed(name: string): HTMLElement {
  const found = connectorsNamed(name);
  if (found.length !== 1)
    throw new Error(`Found ${found.length} connectors named ${name}.`);
  open(found[0]);
  return found[0];
}

function rowName(row: HTMLElement): string | null {
  return (
    row.querySelector<HTMLElement>("[data-connector-status]")?.dataset
      .connectorStatus ?? null
  );
}

function tileButton(item: HTMLElement): HTMLElement | null {
  const only = item.firstElementChild;
  return item.childElementCount === 1 && only instanceof HTMLButtonElement
    ? only
    : null;
}

function tileName(item: HTMLElement): string | null {
  const tile = tileButton(item);
  if (tile === null) return null;
  return (
    tile.getAttribute("aria-label")?.replace("Connect ", "") ?? tile.textContent
  );
}

export function isTile(item: HTMLElement): boolean {
  return tileButton(item) !== null;
}

/** The names under "Your connectors" and "Add a connector", in order. */
export function listedConnectors(): {
  readonly rows: string[];
  readonly tiles: string[];
} {
  const items = listItems().filter(
    ({ dataset }) => dataset.connector?.includes("/") === false,
  );
  return {
    rows: items.flatMap((item) => (isTile(item) ? [] : [rowName(item) ?? ""])),
    tiles: items.flatMap((item) => {
      const name = tileName(item);
      return name === null ? [] : [name];
    }),
  };
}

/** The line that says how a row stands, without the names of its accounts. */
export function standingOf(row: HTMLElement): string {
  return (
    row.querySelector<HTMLElement>("[data-connector-status]")?.textContent ?? ""
  );
}

/** What the list last told a screen reader, and still holds for it. */
export function spokenLine(): string {
  const list = screen.getByRole("region", { name: CONNECTOR_LIST_COPY.title });
  return list.nextElementSibling?.textContent ?? "";
}

function ownButtons(row: HTMLElement): HTMLElement[] {
  return within(row)
    .queryAllByRole("button")
    .filter((button) => button.closest("li") === row);
}

function menuButton(buttons: readonly HTMLElement[]): HTMLElement | undefined {
  return buttons.find((button) =>
    button.getAttribute("aria-label")?.startsWith("More for "),
  );
}

function nameOf(button: HTMLElement): string {
  return button.getAttribute("aria-label") ?? button.textContent;
}

/** Opens a row's "⋯" and returns its items. */
function openMenu(menu: HTMLElement | undefined): HTMLElement[] {
  if (menu === undefined) return [];
  fireEvent.keyDown(menu, { key: "Enter" });
  return screen.queryAllByRole("menuitem");
}

/** What a row's "⋯" holds, empty where it has none. */
export function menuOf(row: HTMLElement): string[] {
  return readMenu(menuButton(ownButtons(row)));
}

function readMenu(menu: HTMLElement | undefined): string[] {
  const items = openMenu(menu);
  const names = items.map((item) => item.textContent);
  if (items.length > 0) fireEvent.keyDown(items[0], { key: "Escape" });
  return names;
}

/** Everything a row or a tile lets a person do, leaving out what only expands. */
export function offeredBy(item: HTMLElement): string[] {
  const { buttons, menu } = actionsOf(item);
  return [...buttons, ...menu];
}

/** Read the buttons and the menu together so each menu opens just once. */
export function actionsOf(item: HTMLElement): {
  buttons: string[];
  menu: string[];
} {
  open(item);
  const buttons = ownButtons(item);
  const menu = menuButton(buttons);
  if (isTile(item))
    return {
      buttons: buttons
        .filter((tile) => !tile.hasAttribute("disabled"))
        .map(() => "Connect"),
      menu: readMenu(menu),
    };
  return {
    buttons: buttons
      .filter(
        (button) => button !== menu && !button.hasAttribute("aria-expanded"),
      )
      .map(nameOf),
    menu: readMenu(menu),
  };
}

/**
 * `waitFor`, for a check that opens a "⋯" to read it. Opening one changes the
 * document, which makes a plain `waitFor` check again without end.
 */
export async function waitForOffer(check: () => void): Promise<void> {
  await waitFor(check, {
    container: document.createElement("div"),
    interval: 5,
  });
}

/** The button of a row that offers `action`, on the row itself. */
export function rowButton(
  row: HTMLElement,
  action: string,
): HTMLElement | undefined {
  open(row);
  return isTile(row) && action === "Connect"
    ? within(row).getByRole("button")
    : ownButtons(row).find((button) => nameOf(button) === action);
}

/** Does `action`, from the row, from its tile, or from its "⋯". */
export function choose(row: HTMLElement, action: string): void {
  const button = rowButton(row, action);
  if (button !== undefined) {
    fireEvent.click(button);
    return;
  }
  const item = openMenu(menuButton(ownButtons(row))).find(
    ({ textContent }) => textContent === action,
  );
  if (item === undefined)
    throw new Error(
      `${rowName(row) ?? "The row"} offers no ${action}, only: ${offeredBy(row).join(", ")}.`,
    );
  fireEvent.click(item);
}

/** Asserts that `name` is a tile that can be pressed to connect it. */
export function expectTile(name: string): void {
  const item = connectorNamed(name);
  expect(isTile(item)).toBe(true);
  expect(offeredBy(item)).toEqual(["Connect"]);
}

/** Does `action` from the "Having trouble?" menu of a row that waits. */
export async function chooseTrouble(
  name: string,
  action: string,
): Promise<void> {
  const trouble = await screen.findByRole("button", {
    name: "Having trouble?",
  });
  expect(trouble.closest("li")).toBe(connectorNamed(name));
  fireEvent.keyDown(trouble, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** Opens the "⋯" of the named row, the only control a row has. */
export async function openRowMenu(name: string): Promise<HTMLElement> {
  await userEvent.click(
    screen.getByRole("button", { name: `Actions for ${name}` }),
  );
  return screen.findByRole("menu");
}

/** What an open menu offers, in order, with "—" where a line divides it. */
export function menuLines(menu: HTMLElement): readonly string[] {
  return Array.from(
    menu.querySelectorAll('[role="menuitem"], [role="separator"]'),
    (line) =>
      line.getAttribute("role") === "separator" ? "—" : line.textContent,
  );
}

export async function chooseInRowMenu(
  name: string,
  item: string,
): Promise<void> {
  const menu = await openRowMenu(name);
  await userEvent.click(within(menu).getByRole("menuitem", { name: item }));
}

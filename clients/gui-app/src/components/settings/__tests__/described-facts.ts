import { within } from "@testing-library/react";

/** The facts a confirm gives as its accessible description, one per line. */
export function describedFacts(dialog: HTMLElement): (string | null)[] {
  const described = document.getElementById(
    dialog.getAttribute("aria-describedby") ?? "",
  );
  if (described === null) throw new Error("expected a described dialog");
  return within(described)
    .getAllByRole("listitem")
    .map((fact) => fact.textContent);
}

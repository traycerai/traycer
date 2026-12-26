import {
  setUpProviderLanding,
  run,
  watched,
} from "@/components/settings/panels/__tests__/provider-landing-fixture";
import { Settings } from "@/components/settings/panels/__tests__/provider-landing-settings";
import { watchedScope } from "@/components/settings/panels/__tests__/held-provider-list";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

setUpProviderLanding();

function minimap(): HTMLElement {
  const row = document.querySelector('[data-sortable-id="minimap"]');
  if (!(row instanceof HTMLElement)) throw new Error("no minimap row");
  return row;
}

describe("an open row while the watched computer drops", () => {
  it("stays open when that computer goes offline and when it comes back", () => {
    const view = render(<Settings first="appearance" />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Layout" }));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /^Conversation/ }));
    fireEvent.click(within(minimap()).getByRole("button"));
    expect(
      within(minimap()).getByRole("radiogroup", { name: "Minimap side" }),
    ).toBeTruthy();

    watched.scope = watchedScope("unreachable", null);
    view.rerender(<Settings first="appearance" />);
    expect(
      within(minimap()).getByRole("radiogroup", { name: "Minimap side" }),
    ).toBeTruthy();

    watched.scope = watchedScope("ready", run.client);
    view.rerender(<Settings first="appearance" />);
    expect(
      within(minimap()).getByRole("radiogroup", { name: "Minimap side" }),
    ).toBeTruthy();
  });
});

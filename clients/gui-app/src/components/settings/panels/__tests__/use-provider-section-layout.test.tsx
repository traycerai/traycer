import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProviderSections } from "@/components/settings/panels/providers-layout";

const viewport = vi.hoisted(() => ({ phone: true }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.phone,
}));

afterEach(cleanup);

/** The Skills and Connectors pages: a menu on a phone, and nothing in a window. */
function OneSection() {
  return (
    <ProviderSections
      providerId="cursor"
      badge={null}
      action={null}
      footer={null}
      tabs={["mcp"]}
      activeTab="mcp"
      onActiveTabChange={() => undefined}
      inertTabs={[]}
      offHintNamesKey={false}
      canEnable
      environmentName={null}
      renderSection={() => <button type="button">Add a connector</button>}
    />
  );
}

it("keeps the keyboard's place on a one-section page as its menu goes and comes back", () => {
  viewport.phone = true;
  const { rerender } = render(<OneSection />);
  const menu = screen.getByRole("combobox");
  menu.focus();

  viewport.phone = false;
  rerender(<OneSection />);

  expect(screen.queryByRole("combobox")).toBeNull();
  const held = document.activeElement;
  expect(held).not.toBe(document.body);
  expect(held?.contains(screen.getByRole("tabpanel"))).toBe(false);
  // A box with `display: contents` takes no focus in a browser.
  expect(held?.classList).not.toContain("contents");

  viewport.phone = true;
  rerender(<OneSection />);
  expect(document.activeElement).toBe(screen.getByRole("combobox"));
});

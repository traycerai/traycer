import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ProviderListRow } from "@/components/providers/provider-list";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { OnboardingProviderGrid } from "@/components/onboarding/onboarding-provider-grid";

const providerIds = [
  "codex",
  "claude-code",
  "opencode",
  "traycer",
  "openrouter",
] as const;

const rows = providerIds.map(
  (providerId) =>
    ({
      providerId,
      active: false,
      dimmed: false,
      enabled: true,
      badge: null,
      description: null,
      trailing: null,
      disabledReason: null,
      phoneDescription: null,
      onSelect: null,
    }) satisfies ProviderListRow,
);

vi.mock("@/components/providers/provider-list", () => ({
  ProviderList: (props: {
    readonly rows: ReadonlyArray<ProviderListRow>;
    readonly ariaLabel: string;
    readonly className: string;
  }) => (
    <ul
      aria-label={props.ariaLabel}
      className={props.className}
      data-testid="provider-list"
    >
      {props.rows.map((row) => (
        <li key={row.providerId}>
          <button type="button" aria-label={row.providerId}>
            {row.providerId}
          </button>
        </li>
      ))}
    </ul>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("<OnboardingProviderGrid />", () => {
  it("renders every provider at once, with no pagination chrome", () => {
    render(<OnboardingProviderGrid rows={rows} />);

    for (const providerId of providerIds) {
      expect(screen.getByRole("button", { name: providerId })).toBeTruthy();
    }
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /next providers/i }),
    ).toBeNull();
  });

  it("lets the board scroll with its scrollbar showing, and hides it on a phone", () => {
    const { unmount } = render(<OnboardingProviderGrid rows={rows} />);
    expect(
      screen.getByTestId("onboarding-provider-grid").className,
    ).not.toContain("no-scrollbar");
    unmount();

    setPhoneLayoutOnly(true);
    try {
      render(<OnboardingProviderGrid rows={rows} />);
      expect(
        screen.getByTestId("onboarding-provider-grid").className,
      ).toContain("no-scrollbar");
    } finally {
      setPhoneLayoutOnly(false);
    }
  });

  it("releases the desktop height cap when the window becomes a phone's", () => {
    render(<OnboardingProviderGrid rows={rows} />);
    const grid = screen.getByTestId("onboarding-provider-grid");
    const box = new DOMRect(0, 0, 100, 100);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box);
    Object.defineProperty(grid, "clientHeight", { value: 100 });
    Object.defineProperty(grid, "offsetHeight", { value: 100 });
    act(() => {
      fireEvent(window, new Event("resize"));
    });
    expect(grid.style.maxHeight).toBe("100px");

    setPhoneLayoutOnly(true);
    try {
      act(() => {
        fireEvent(window, new Event("resize"));
      });
      expect(grid.style.maxHeight).toBe("");
    } finally {
      setPhoneLayoutOnly(false);
    }
  });
});

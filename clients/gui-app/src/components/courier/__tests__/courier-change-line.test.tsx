import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CourierChangeLine } from "@/components/courier/courier-change-line";

const openLink = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

const WORDS = "Resolved CHECKOUT-42 in Sentry";
const URL = "https://sentry.io/issues/42";

function line(url: string | null) {
  return (
    <CourierChangeLine
      change={{
        kind: "changed",
        provider: "sentry",
        outcome: "done",
        line: WORDS,
        url,
        always: null,
      }}
      findUnitId="line-unit"
    />
  );
}

function note(url: string | null) {
  return (
    <CourierChangeLine
      change={{
        kind: "changed",
        provider: "pagerduty",
        outcome: "done",
        line: "Added a note on the incident",
        url,
        always: null,
      }}
      findUnitId="line-unit"
    />
  );
}

afterEach(() => {
  cleanup();
  openLink.mockClear();
});

describe("CourierChangeLine", () => {
  it("says the server's words and opens what was changed on a press", () => {
    render(line(URL));

    expect(screen.getByText(WORDS)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: `${WORDS}, open` }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      URL,
      "markdown",
      expect.anything(),
    );
  });

  it("is no button without a url", () => {
    render(line(null));

    expect(screen.getByText(WORDS)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("cuts long words short, but not a PagerDuty note's", () => {
    const { container, rerender } = render(line(URL));
    expect(container.querySelector(".truncate")?.textContent).toBe(WORDS);

    rerender(note("https://acme.pagerduty.com/1"));
    expect(container.querySelector(".truncate")).toBeNull();
  });

  it("says in words where a PagerDuty note's row leads, only when it leads there", () => {
    const { container, rerender } = render(
      note("https://acme.pagerduty.com/1"),
    );

    const name = "Added a note on the incident · Open in PagerDuty";
    fireEvent.click(screen.getByRole("button", { name }));
    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://acme.pagerduty.com/1",
      "markdown",
      expect.anything(),
    );
    expect(container.textContent).toContain("· Open in PagerDuty");

    rerender(note(null));
    expect(container.textContent).toBe("Added a note on the incident");
  });
});

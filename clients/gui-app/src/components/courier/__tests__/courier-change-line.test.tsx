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
});

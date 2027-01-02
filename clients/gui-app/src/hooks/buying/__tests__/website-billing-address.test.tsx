/** The address the website hands to the browser for adding credit. */
import "../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { AddCreditsLink } from "@/components/composer/add-credits-link";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import { setWebApp } from "@/lib/mobile-app";
import { RunnerHostContext } from "@/providers/runner-host-context";

afterEach(() => {
  cleanup();
  setWebApp(false);
  setHostedSignIn(false);
});

describe("adding credit on the website", () => {
  it("opens the billing page on the page's own address, and says it came from the web", async () => {
    // As the website's entry sets them.
    setWebApp(true);
    setHostedSignIn(true);
    const openExternalLink = vi.fn(() => Promise.resolve());
    renderWithQueryClient(
      <RunnerHostContext value={createFakeRunnerHost({ openExternalLink })}>
        <AddCreditsLink
          configuration={{ kind: "personal" }}
          testId="add-credits"
        />
      </RunnerHostContext>,
    );

    fireEvent.click(screen.getByTestId("add-credits"));

    await waitFor(() =>
      expect(openExternalLink).toHaveBeenCalledExactlyOnceWith(
        `${window.location.origin}/dashboard/billing?from=web`,
      ),
    );
  });
});

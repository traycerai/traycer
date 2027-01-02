import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { AddCreditsLink } from "@/components/composer/add-credits-link";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { useAuthStore } from "@/stores/auth/auth-store";

const mocks = vi.hoisted(
  (): {
    openLink: (url: string, kind: string) => void;
    storefront: IAppStorefrontHost | null;
  } => ({ openLink: vi.fn(), storefront: null }),
);

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://platform.example.dev/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://platform.example.dev/sign-in",
    appStorefront: mocks.storefront,
  }),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string, kind: string) => {
    mocks.openLink(url, kind);
    return Promise.resolve();
  },
}));

const POOL: StageConfiguration = {
  kind: "team",
  teamId: "team-pool",
  teamName: "pool-e2e-fixture",
};

function openAddCredits(configuration: StageConfiguration): void {
  renderWithQueryClient(
    <AddCreditsLink configuration={configuration} testId="add-credits" />,
  );
  fireEvent.click(screen.getByTestId("add-credits"));
}

describe("<AddCreditsLink />", () => {
  beforeEach(() => {
    useAuthStore.setState({ shareableTeams: [] });
  });
  afterEach(() => {
    cleanup();
    vi.mocked(mocks.openLink).mockReset();
    mocks.storefront = null;
    leaveBuyingCase();
    setHostedSignIn(false);
    useAuthStore.setState({ shareableTeams: [] });
  });

  it("draws no link for a team's member who is not its Admin, and never the Personal top-up", () => {
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-pool", slug: "pool-e2e-fixture", avatarUrl: null },
      ],
    });
    renderWithQueryClient(
      <AddCreditsLink configuration={POOL} testId="add-credits" />,
    );

    expect(screen.queryByTestId("add-credits")).toBeNull();
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it("on the website, stays on the page's own address and says so", () => {
    setHostedSignIn(true);

    openAddCredits({ kind: "personal" });

    expect(mocks.openLink).toHaveBeenCalledWith(
      `${window.location.origin}/dashboard/billing?from=web`,
      "account",
    );
  });

  it("opens the person's own billing page for Personal", () => {
    openAddCredits({ kind: "personal" });

    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://platform.example.dev/billing?from=app",
      "account",
    );
  });

  it.each(BUYING_CASES)(
    "shows on $name what that place may say about buying",
    (buyingCase) => {
      mocks.storefront = enterBuyingCase(buyingCase);
      const { container } = renderWithQueryClient(
        <AddCreditsLink
          configuration={{ kind: "personal" }}
          testId="add-credits"
        />,
      );

      if (buyingCase.offer === "link") {
        fireEvent.click(screen.getByTestId("add-credits"));
        expect(mocks.openLink).toHaveBeenCalledTimes(1);
        return;
      }
      expect(screen.queryByTestId("add-credits")).toBeNull();
      if (buyingCase.offer === "words") {
        expect(container.textContent).toBe(
          "You can add credit on our website.",
        );
      } else {
        expect(container.textContent).not.toMatch(SAYS_OF_BUYING);
      }
    },
  );
});

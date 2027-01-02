import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CurrentDraftTarget } from "@/components/environments/draft-destination";
import { LandingTeamChatLine } from "@/components/home/composer/landing-team-chat-line";

afterEach(cleanup);

describe("<LandingTeamChatLine />", () => {
  it("says who will read the first chat when the owner is a team", () => {
    render(
      <LandingTeamChatLine
        hostId="local"
        pending={false}
        owner={{ teamId: "t1", slug: "acme" }}
      />,
    );

    expect(screen.getByTestId("landing-team-first-chat-line").textContent).toBe(
      "Agents here are visible to everyone in acme",
    );
  });

  it.each([
    ["", "Production has reached its spending limit for this month."],
    [
      "Meera, Ravi",
      "Production has reached its spending limit for this month. Meera, Ravi can raise it.",
    ],
  ])(
    "shows the spending limit notice with contacts %j",
    (contacts, sentence) => {
      const home = {
        id: "prod",
        name: "Production",
        owner: "Acme",
        ownerId: "acme",
        personal: false,
        isDefault: false,
        ownerCount: 2,
        everyone: true,
        role: "Editor",
        generation: "1",
        capabilities: ["createWork"],
      } as const;
      render(
        <CurrentDraftTarget
          value={{
            choices: [home],
            choose: vi.fn(),
            preview: {
              home,
              computer: "",
              payer: null,
              previous: null,
              readers: 0,
              sandbox: null,
              refusal: { contacts },
            },
          }}
        >
          <LandingTeamChatLine hostId="local" pending={false} owner={null} />
        </CurrentDraftTarget>,
      );
      expect(
        within(screen.getByRole("alert")).getByText(/^Production has reached/)
          .textContent,
      ).toBe(sentence);
    },
  );

  it("is absent when the owner is Personal", () => {
    render(<LandingTeamChatLine hostId="local" pending={false} owner={null} />);

    expect(screen.queryByTestId("landing-team-first-chat-line")).toBeNull();
  });
});

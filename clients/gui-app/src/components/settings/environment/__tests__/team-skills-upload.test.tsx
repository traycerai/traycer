import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EnvironmentSkillsPage } from "@/components/settings/environment/environment-skills";
import { negotiateMethods, teamEnvironments } from "./mcp-skills-test-support";
import {
  mountTeamPage,
  poolSource,
  requireTeamHostBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
// The ambient host binding is what the viewing-host binding re-provides.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

beforeEach(() => {
  negotiateMethods({
    "environment.configuration.skills.list": { major: 1, minor: 1 },
    "environment.configuration.skills.upload": { major: 1, minor: 0 },
  });
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
});

function handlers(
  upload: () => {
    outcome: "saved" | "forbidden" | "refused" | "not_served";
    reason: string | null;
  },
) {
  return {
    "environment.configuration.skills.list": () => ({
      outcome: "listed" as const,
      revision: "rev-1",
      policyRevision: null,
      skills: [
        {
          name: "review",
          description: "Review a change.",
          origin: "room" as const,
          edited: false,
          offFor: [],
          policy: "evolve" as const,
          version: null,
          updateAvailable: false,
          upstream: null,
        },
      ],
      deletedBundled: [],
    }),
    "environment.list": () => teamEnvironments,
    "environment.configuration.skills.upload": upload,
  } as const;
}

const SAVED = { outcome: "saved" as const, reason: null };

function skillArchive(): File {
  return new File([new Uint8Array([1, 2, 3, 4])], "review.tar.gz", {
    type: "application/gzip",
  });
}

describe("Skills upload", () => {
  it("uploads the named archive to the service and clears the saved draft", async () => {
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers(() => SAVED),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    await userEvent.type(
      await screen.findByLabelText("Skill name"),
      " review ",
    );
    await userEvent.upload(
      screen.getByLabelText("Skill folder archive"),
      skillArchive(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add a skill" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.skills.upload"),
      ).toEqual([
        { environmentId: "env-a", name: "review", archive: "AQIDBA==" },
      ]);
    });
    // A saved upload clears the draft.
    await waitFor(() => {
      expect(screen.getByLabelText("Skill name")).toHaveProperty("value", "");
    });
  });

  it.each([
    {
      answer: { outcome: "refused" as const, reason: "no_skill_md" },
      line: "No SKILL.md found in that source.",
    },
    {
      answer: { outcome: "refused" as const, reason: "invalid_archive" },
      line: "Couldn't read the skill archive.",
    },
    {
      answer: { outcome: "refused" as const, reason: "not_ready" },
      line: "This configuration isn't ready to change these settings yet.",
    },
    {
      answer: { outcome: "refused" as const, reason: "invalid_name" },
      line: "review has a name a skill can't have.",
    },
    {
      answer: { outcome: "refused" as const, reason: "too_large" },
      line: "Couldn't add this skill.",
    },
    {
      answer: { outcome: "refused" as const, reason: "read_only" },
      line: "review is set to Auto-update or Frozen, so it can't be replaced. Switch it to Evolve first.",
    },
    {
      answer: { outcome: "forbidden" as const, reason: null },
      line: "Only Acme's editors can add skills to it.",
    },
    {
      answer: { outcome: "refused" as const, reason: "something_new" },
      line: "Couldn't add this skill.",
    },
  ])(
    "says why the host refused the upload ($answer.outcome, $answer.reason) and keeps the draft",
    async ({ answer, line }) => {
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers(() => answer),
      );
      render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

      await userEvent.type(
        await screen.findByLabelText("Skill name"),
        "review",
      );
      await userEvent.upload(
        screen.getByLabelText("Skill folder archive"),
        skillArchive(),
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Add a skill" }),
      );

      const form = screen.getByRole("region", { name: "Add a skill" });
      await waitFor(() => {
        expect(within(form).getByRole("status").textContent).toBe(line);
      });
      expect(screen.getByLabelText("Skill name")).toHaveProperty(
        "value",
        "review",
      );
    },
  );

  it("refuses an archive over 32 MB without sending it", async () => {
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers(() => SAVED),
    );
    render(<EnvironmentSkillsPage />, { wrapper: harness.Wrapper });

    const big = skillArchive();
    Object.defineProperty(big, "size", { value: 33 * 1024 * 1024 });
    await userEvent.type(await screen.findByLabelText("Skill name"), "review");
    await userEvent.upload(screen.getByLabelText("Skill folder archive"), big);
    await userEvent.click(screen.getByRole("button", { name: "Add a skill" }));

    expect(
      await screen.findByText("Choose a skill smaller than 32 MB."),
    ).toBeTruthy();
    expect(
      harness.paramsOf("environment.configuration.skills.upload"),
    ).toHaveLength(0);
  });

  it("gives a viewer the skills with no upload verb", async () => {
    render(<EnvironmentSkillsPage />, {
      wrapper: mountTeamPage(
        poolSource("viewer"),
        handlers(() => SAVED),
      ).Wrapper,
    });

    expect(await screen.findByText("review")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a skill" })).toBeNull();
    expect(screen.queryByLabelText("Skill folder archive")).toBeNull();
  });
});

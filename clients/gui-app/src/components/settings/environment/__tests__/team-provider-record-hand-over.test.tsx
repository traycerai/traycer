import "./team-provider-profiles-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamProfileRecordWireRow,
} from "./team-configuration-test-support";
import { negotiateMethods, reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  cursorProviderWithTeamRecordKey,
  handlers,
  openProfileEditor,
} from "./team-providers-test-support";
import { pickProvider } from "@/components/settings/panels/__tests__/provider-switcher-test-support";

/** The team Providers page, with a computer that answers a hand-over. */
async function openTeamProviders(provider: ProviderCliState) {
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({ providers: [provider], native: null }),
      "environment.readNow": () => ({ applied: true }),
    },
    "providers",
  );
  negotiateMethods({ "providers.list": { major: 10, minor: 13 } });
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
}

function teamAccount(
  kind: TeamProfileRecordWireRow["kind"],
): TeamProfileRecordWireRow {
  return teamProfileRecord({
    profileId: "team-api-key",
    harnessId: "claude",
    name: "Team account",
    readerLabel: "live",
    kind,
  });
}

function authnWrites(): string[] {
  return teamProfileRecordHttpBoundary.calls
    .filter((call) => call.method !== "GET")
    .map((call) => `${call.method} ${new URL(call.url).pathname}`);
}

describe("team provider record writes are handed to the computer", () => {
  it.each([
    {
      write: "Remove",
      path: "remove",
      press: async (editor: HTMLElement) => {
        await userEvent.click(
          within(editor).getByRole("button", { name: "Remove profile" }),
        );
        const confirmation = await screen.findByRole("dialog", {
          name: "Remove Team account?",
        });
        await userEvent.click(
          within(confirmation).getByRole("button", { name: "Remove" }),
        );
      },
    },
    {
      write: "Sign out",
      path: "sign-out",
      press: async (editor: HTMLElement) => {
        await userEvent.click(
          within(editor).getByRole("button", { name: "Sign out" }),
        );
        const confirmation = await screen.findByRole("dialog", {
          name: "Sign out of Team account in Acme?",
        });
        await userEvent.click(
          within(confirmation).getByRole("button", { name: "Sign out" }),
        );
      },
    },
    {
      write: "Rename",
      path: "name",
      press: async (editor: HTMLElement) => {
        fireEvent.change(within(editor).getByLabelText("Profile name"), {
          target: { value: "Renamed account" },
        });
        await userEvent.click(
          within(editor).getByRole("button", { name: "Save changes" }),
        );
      },
    },
  ])("hands over a team profile's $write", async ({ path, press }) => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([teamAccount("oauth_code")]),
    };
    teamProfileRecordHttpBoundary.action = {
      status: 200,
      body: {
        profileId: "team-api-key",
        harnessId: "claude",
        recordRevision: "2",
        ...(path === "name" ? { name: "Renamed account" } : {}),
      },
    };
    const harness = await openTeamProviders(claudeLoginProviderRow());
    await screen.findByRole("button", {
      name: "Claude Code profile: Team account",
    });

    await press(await openProfileEditor());

    // The editor closes once the write is accepted and settled.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(authnWrites()).toContain(
      `POST /api/v3/environments/env-a/profile-records/team-api-key/${path}`,
    );
    expect(harness.paramsOf("environment.readNow")).toEqual([
      { environmentId: "env-a" },
    ]);
  });

  it.each([
    {
      action: "set",
      button: "Save for Acme",
      method: "PUT",
      before: "Not set",
      after: "Key set",
    },
    {
      action: "clear",
      button: "Clear",
      method: "DELETE",
      before: "Key set",
      after: "Not set",
    },
  ])(
    "hands over a team provider API key $action",
    async ({ action, button, method, before, after }) => {
      const keyRecord = {
        profileId: "team-key-profile",
        providerId: "cursor",
        state: action === "set" ? "live" : "removed",
        signInNumber: "1",
        recordRevision: "2",
        personIntentNumber: "1",
      };
      const listShowing = (state: string) => ({
        status: 200,
        body: {
          ...teamProfileRecordsBody([]),
          providerKeys:
            state === "Key set"
              ? [{ ...keyRecord, state: "live", removedAt: null }]
              : [],
        },
      });
      teamProfileRecordHttpBoundary.list = listShowing(before);
      teamProfileRecordHttpBoundary.keyAction = {
        status: 200,
        body: keyRecord,
      };
      const harness = await openTeamProviders(
        cursorProviderWithTeamRecordKey(),
      );
      await screen.findByTestId("provider-switcher");
      pickProvider("Cursor");
      const input = await screen.findByLabelText("API key");
      await screen.findByText(before);
      if (action === "set")
        await userEvent.type(input, "cursor-private-test-key");
      teamProfileRecordHttpBoundary.list = listShowing(after);

      await userEvent.click(screen.getByRole("button", { name: button }));

      // Drawn from the reread, which follows the hand-over.
      await screen.findByText(after);
      expect(authnWrites()).toContain(
        `${method} /api/v3/environments/env-a/provider-keys/cursor`,
      );
      expect(harness.paramsOf("environment.readNow")).toEqual([
        { environmentId: "env-a" },
      ]);
    },
  );

  it("hands over a team profile's replaced API key", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([teamAccount("api_key")]),
    };
    const harness = await openTeamProviders(claudeLoginProviderRow());
    await screen.findByRole("button", {
      name: "Claude Code profile: Team account",
    });
    const editor = await openProfileEditor();
    const input = within(editor).getByPlaceholderText("Replace stored key…");
    await userEvent.type(input, "synthetic-replacement-key");
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        { ...teamAccount("api_key"), name: "Reread account" },
      ]),
    };

    await userEvent.click(
      within(editor).getByRole("button", { name: "Replace key" }),
    );

    // The reread follows the hand-over; the field empties before both.
    await within(editor).findByDisplayValue("Reread account");
    // Only an accepted key empties the field.
    expect(input).toHaveProperty("value", "");
    expect(authnWrites()).toContain(
      "POST /api/v3/environments/env-a/secrets/harness-connections/team-api-key/connect",
    );
    expect(harness.paramsOf("environment.readNow")).toEqual([
      { environmentId: "env-a" },
    ]);
  });
});

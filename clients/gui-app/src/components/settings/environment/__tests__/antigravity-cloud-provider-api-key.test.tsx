import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  changeProviderKeyRecordViaHttp,
  isProviderKeyProviderId,
} from "@traycer-clients/shared/host-client/provider-api-key-change";
import {
  PROVIDER_KEY_SECRET_NAMES,
  teamProviderStateWord,
} from "@/components/settings/environment/team-provider-state-word";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { recordKeyCustodyLine } from "@/lib/providers/provider-key-custody";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  negotiateMethods,
  reachableHost,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  cursorProviderListRow,
  handlers,
} from "@/components/settings/environment/__tests__/team-providers-test-support";
import { pickProvider } from "@/components/settings/panels/__tests__/provider-switcher-test-support";

const PERSONAL_ENVIRONMENT = "env-personal-agy";
const AUTHN_BASE = "https://authn.example.invalid";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface KeyRow {
  readonly profileId: string;
  readonly providerId: "antigravity";
  readonly state: "live" | "removed";
  readonly signInNumber: string;
  readonly recordRevision: string;
  readonly personIntentNumber: string;
  readonly removedAt: number | null;
}

function buildKeyRow(
  environmentId: string,
  state: "live" | "removed",
  revision: number,
): KeyRow {
  return {
    profileId: `pk-${environmentId}-antigravity`,
    providerId: "antigravity",
    state,
    signInNumber: "1",
    recordRevision: String(revision),
    personIntentNumber: String(revision),
    removedAt: state === "removed" ? 1_700_000_000_000 : null,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.setState({ status: "signed-out", shareableTeams: [] });
  useSelectionAuthorityStore.getState().reset();
});

describe("Antigravity cloud API key helpers and CloudProviderApiKeySection", () => {
  it("recognizes antigravity in isProviderKeyProviderId, maps GEMINI_API_KEY in PROVIDER_KEY_SECRET_NAMES and teamProviderStateWord, and formats OpenRouter's custody text", () => {
    expect(isProviderKeyProviderId("antigravity")).toBe(true);
    expect(PROVIDER_KEY_SECRET_NAMES.antigravity).toBe("GEMINI_API_KEY");

    const liveSecret: EnvironmentSecret = {
      secretId: "sec-agy-1",
      name: "GEMINI_API_KEY",
      kind: "provider",
      protocol: null,
      destinations: [],
      mode: "secret",
      state: "active",
      currentVersionId: "v1",
      revoked: false,
      updatedAt: 1,
    };
    const revokedSecret: EnvironmentSecret = {
      ...liveSecret,
      secretId: "sec-agy-revoked",
      revoked: true,
    };
    expect(
      teamProviderStateWord({
        providerId: "antigravity",
        harnessId: "antigravity",
        plans: [],
        secrets: [liveSecret],
      }),
    ).toBe("key");
    expect(
      teamProviderStateWord({
        providerId: "antigravity",
        harnessId: "antigravity",
        plans: [],
        secrets: [revokedSecret],
      }),
    ).toBe("no plan");

    const personalLine = recordKeyCustodyLine("antigravity", "Personal");
    const teamLine = recordKeyCustodyLine("antigravity", "Acme");
    const fallbackLine = recordKeyCustodyLine("antigravity", null);

    // Every computer running the environment receives the key, as
    // OpenRouter's does.
    expect(personalLine).toBe(recordKeyCustodyLine("openrouter", "Personal"));
    expect(teamLine).toBe(
      "Stored encrypted in Traycer's cloud. Computers running Acme receive the value, readable by their tools and agents; sandboxes use it without seeing it.",
    );
    expect(fallbackLine).toBe(recordKeyCustodyLine("openrouter", null));
  });

  it("changes antigravity provider key records via changeProviderKeyRecordViaHttp for set and clear", async () => {
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      let url = "";
      if (typeof input === "string") url = input;
      else if (input instanceof URL) url = input.toString();
      else url = input.url;
      expect(url).toBe(
        `${AUTHN_BASE}/api/v3/environments/${PERSONAL_ENVIRONMENT}/provider-keys/antigravity`,
      );
      const isPut = init?.method === "PUT";
      const record = buildKeyRow(
        PERSONAL_ENVIRONMENT,
        isPut ? "live" : "removed",
        isPut ? 1 : 2,
      );
      return Promise.resolve(
        jsonResponse(200, {
          profileId: record.profileId,
          providerId: record.providerId,
          state: record.state,
          signInNumber: record.signInNumber,
          recordRevision: record.recordRevision,
          personIntentNumber: record.personIntentNumber,
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const setResult = await changeProviderKeyRecordViaHttp(
      AUTHN_BASE,
      "synthetic-bearer",
      () => true,
      PERSONAL_ENVIRONMENT,
      "antigravity",
      { action: "set", apiKey: "fake-agy-api-key" },
      null,
      null,
    );
    expect(setResult).toMatchObject({
      kind: "record",
      record: { providerId: "antigravity", state: "live" },
    });

    const clearResult = await changeProviderKeyRecordViaHttp(
      AUTHN_BASE,
      "synthetic-bearer",
      () => true,
      PERSONAL_ENVIRONMENT,
      "antigravity",
      { action: "clear" },
      null,
      null,
    );
    expect(clearResult).toMatchObject({
      kind: "record",
      record: { providerId: "antigravity", state: "removed" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renders OpenRouter's custody text inside CloudProviderApiKeySection when recordEnvironmentId matches environmentId", async () => {
    const antigravityRow: ProviderCliState = {
      ...cursorProviderListRow(),
      providerId: "antigravity",
      apiKey: {
        supported: true,
        configured: false,
        source: null,
        recordEnvironmentId: "env-a",
      },
    };
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([]),
    };
    const boundary = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({ providers: [antigravityRow], native: null }),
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

    render(<EnvironmentProviderSource />, { wrapper: boundary.Wrapper });
    await screen.findByTestId("provider-switcher");
    pickProvider("Antigravity");
    await userEvent.click(await screen.findByRole("tab", { name: "Account" }));
    await screen.findByPlaceholderText("Paste your Gemini API key");
    expect(
      screen.queryByPlaceholderText("Paste your Antigravity API key"),
    ).toBeNull();

    expect(
      await screen.findByText(
        "Stored encrypted in Traycer's cloud. Computers running Acme receive the value, readable by their tools and agents; sandboxes use it without seeing it.",
      ),
    ).toBeTruthy();
  });
});

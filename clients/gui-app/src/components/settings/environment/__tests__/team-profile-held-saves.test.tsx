import "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { TeamProfileApiKeyForm } from "@/components/settings/environment/team-profile-api-key-form";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  controlTeamSignIn,
  deferTeamProfileItemWrite,
  deferTeamProfileRecordAnswer,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  poolSource,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamSignInControl,
} from "./team-configuration-test-support";
import { reachableHost } from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  openProfileEditor,
  teamProviderProfile,
} from "./team-providers-test-support";

const PROFILE_ID = "team-held-profile";
const PROFILE_NAME = "Team held profile";
const RECORD_PATH = `/api/v3/environments/env-a/profile-records/${PROFILE_ID}`;
const ITEMS_PATH = "/api/v3/environments/env-a/items/managed_profile";

function seedRecordsOfOneProfile(): void {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([
      teamProfileRecord({
        profileId: PROFILE_ID,
        harnessId: "claude",
        name: PROFILE_NAME,
        readerLabel: "live",
        kind: "oauth_code",
      }),
    ]),
  };
  teamProfileRecordHttpBoundary.items = {
    status: 200,
    body: {
      items: [
        configurationItem({
          kind: "managed_profile",
          key: `claude:${PROFILE_ID}`,
          value: {
            name: PROFILE_NAME,
            color: null,
            harnessId: "claude",
            accountIdentity: null,
            needsLink: false,
            enabled: true,
          },
          revision: 1,
        }),
      ],
    },
  };
}

/** The team page with its profile editor open, pressed on by the signed-in account. */
async function openHeldProfileEditor() {
  seedRecordsOfOneProfile();
  const harness = mountTeamPageThroughBoundary(
    "admin",
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [claudeLoginProviderRow()],
        native: null,
      }),
      "environment.readNow": () => ({ applied: true }),
    },
    "providers",
  );
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  const signIn = controlTeamSignIn(harness);
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  await screen.findByRole("button", {
    name: `Claude Code profile: ${PROFILE_NAME}`,
  });
  const editor = await openProfileEditor();
  return { harness, signIn, editor };
}

function switchWindowTo(signIn: TeamSignInControl, userId: string): void {
  signIn.switchTo(userId);
  admitCurrentUserToTeamWindow();
}

function recordPosts(action: string) {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) =>
      call.method === "POST" && call.url.endsWith(`${RECORD_PATH}/${action}`),
  );
}

function itemPuts() {
  return teamProfileRecordHttpBoundary.calls.filter(
    (call) => call.method === "PUT" && call.url.endsWith(ITEMS_PATH),
  );
}

describe("A team profile record write held before it is sent", () => {
  it("sends a held rename to no one, and tells the next account nothing, when the window switched before the release", async () => {
    const { harness, signIn, editor } = await openHeldProfileEditor();
    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    onlineManager.setOnline(false);
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    switchWindowTo(signIn, "user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(recordPosts("name")).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a Save's colour change to no one, when the window switched after its rename was sent", async () => {
    const { harness, signIn, editor } = await openHeldProfileEditor();
    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    await userEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    const renameAnswer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = renameAnswer;
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(recordPosts("name")).toHaveLength(1));

    switchWindowTo(signIn, "user-b");
    renameAnswer.resolve({
      status: 200,
      body: {
        profileId: PROFILE_ID,
        harnessId: "claude",
        recordRevision: "2",
        name: "Renamed",
      },
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(recordPosts("name")).toHaveLength(1);
    expect(itemPuts()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a held Remove to no one, and hands nothing to the computer, when the window switched before the release", async () => {
    const { harness, signIn, editor } = await openHeldProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Remove profile" }),
    );
    const confirmation = await screen.findByRole("dialog", {
      name: `Remove ${PROFILE_NAME}?`,
    });
    onlineManager.setOnline(false);
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    switchWindowTo(signIn, "user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(recordPosts("remove")).toEqual([]);
    expect(harness.paramsOf("environment.readNow")).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("hands nothing to the computer when the window switches while an accepted Remove is in flight", async () => {
    const { harness, signIn, editor } = await openHeldProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Remove profile" }),
    );
    const confirmation = await screen.findByRole("dialog", {
      name: `Remove ${PROFILE_NAME}?`,
    });
    const removeAnswer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = removeAnswer;
    await userEvent.click(
      within(confirmation).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(recordPosts("remove")).toHaveLength(1));

    switchWindowTo(signIn, "user-b");
    removeAnswer.resolve({
      status: 200,
      body: {
        profileId: PROFILE_ID,
        harnessId: "claude",
        recordRevision: "2",
      },
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(recordPosts("remove")).toHaveLength(1);
    expect(harness.paramsOf("environment.readNow")).toEqual([]);
  });

  it("sends a held availability switch to no one when the window switched before the release", async () => {
    seedRecordsOfOneProfile();
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      handlers(() => []),
      null,
    );
    const signIn = controlTeamSignIn(harness);
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    const enabledSwitch = await screen.findByRole("switch", {
      name: `Allow agents to use ${PROFILE_NAME}`,
    });
    onlineManager.setOnline(false);
    await userEvent.click(enabledSwitch);
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    switchWindowTo(signIn, "user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(itemPuts()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("A team answer that arrives after its sign-in ended", () => {
  async function pressApiKeyReplace() {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-api-key",
          harnessId: "claude",
          name: "Team API key",
          readerLabel: "live",
          kind: "api_key",
        }),
      ]),
    };
    const harness = mountTeamPageThroughBoundary(
      "admin",
      {
        ...handlers(() => []),
        "environment.readNow": () => ({ applied: true }),
      },
      "providers",
    );
    await waitFor(() => {
      expect(useAuthStore.getState().contextMetadata?.userId).toBe(
        "team-test-user",
      );
    });
    admitCurrentUserToTeamWindow();
    const signIn = controlTeamSignIn(harness);
    render(
      <TeamProfileApiKeyForm
        providerId="claude-code"
        profile={teamProviderProfile({
          profileId: "team-api-key",
          label: "Team API key",
          authStatus: "authenticated",
          personNotice: null,
          apiKeyConfigured: true,
        })}
        environmentId="env-a"
        reread={() => harness.auth.readProfileRecords("env-a", null)}
      />,
      { wrapper: harness.Wrapper },
    );
    const answer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextReplaceKeyAnswer = answer;
    fireEvent.change(await screen.findByLabelText("API key"), {
      target: { value: "synthetic-replacement-key" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Replace key" }));
    await waitFor(() =>
      expect(
        teamProfileRecordHttpBoundary.calls.some((call) =>
          call.url.endsWith("/connect"),
        ),
      ).toBe(true),
    );
    const fail = (): void =>
      answer.resolve({ status: 422, body: { code: "harness_token_shape" } });
    const accept = (): void =>
      answer.resolve({
        status: 200,
        body: {
          profileId: "team-api-key",
          harnessId: "claude",
          kind: "api_key",
          status: "connected",
        },
      });
    return { harness, signIn, fail, accept };
  }

  it("tells nothing of a failed API key replacement once another account signed in", async () => {
    const { harness, signIn, fail } = await pressApiKeyReplace();

    switchWindowTo(signIn, "user-b");
    fail();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(screen.queryByText("Couldn't save the API key.")).toBeNull();
  });

  it("tells the same account a failed API key replacement after it signed in again", async () => {
    const { signIn, fail } = await pressApiKeyReplace();

    signIn.reenter();
    fail();

    expect(await screen.findByText("Couldn't save the API key.")).toBeTruthy();
  });

  it("hands nothing to the computer when the window switches while an accepted API key replacement is in flight", async () => {
    const { harness, signIn, accept } = await pressApiKeyReplace();

    switchWindowTo(signIn, "user-b");
    accept();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(
      teamProfileRecordHttpBoundary.calls.filter((call) =>
        call.url.endsWith("/connect"),
      ),
    ).toHaveLength(1);
    expect(harness.paramsOf("environment.readNow")).toEqual([]);
  });

  it("shows no outcome of a team colour change answered forbidden once another account signed in", async () => {
    const { harness, signIn, editor } = await openHeldProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    const write = deferTeamProfileItemWrite();
    teamProfileRecordHttpBoundary.deferredItemWrite = write;
    await userEvent.click(
      within(editor).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(itemPuts()).toHaveLength(1));

    switchWindowTo(signIn, "user-b");
    write.resolve(403);
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(
      screen.queryByText("You no longer have access to change these settings."),
    ).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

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
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  controlTeamSignIn,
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
  render(<TeamProviders />, { wrapper: harness.Wrapper });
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

  it("sends a held Remove to no one when the window switched before the release", async () => {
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
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a held availability switch to no one when the window switched before the release", async () => {
    seedRecordsOfOneProfile();
    const harness = mountVerifiedTeamProvidersPage(
      poolSource("editor"),
      handlers(() => []),
    );
    const signIn = controlTeamSignIn(harness);
    render(<TeamProviders />, { wrapper: harness.Wrapper });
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

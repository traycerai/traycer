import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  LANDING_SURFACE,
  WORK_PROFILE,
  clickComposerSend,
  mountComposer,
  payloadAt,
  payloadProfileId,
  recordedProfiles,
  submitShownProfile,
  selectCodexHarness,
  setComposerPlacementHostless,
  setSandboxOfferedAgents,
  setCodexProviderQuery,
  typeComposerContent,
  updateProvidersQuery,
  toolbar,
} from "./landing-composer-real-actions-harness";

describe("a signed-out Terminal login submitted from the landing composer", () => {
  it("runs the first message on the signed-in profile and stores Terminal as last-run", async () => {
    mountComposer(null, null);
    const request = await submitShownProfile(WORK_PROFILE);

    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: null,
      epicProfileId: null,
    });
  });

  it("records the profile in last-run when the person picked it", async () => {
    mountComposer(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    act(() => {
      commitProfileSelection(toolbar(), WORK_PROFILE);
    });

    const request = await submitShownProfile(WORK_PROFILE);
    const epicId = payloadAt(request, ["epic", "id"]);
    if (typeof epicId !== "string") {
      throw new Error("epic.create did not name an epic");
    }
    expect(recordedProfiles(epicId)).toEqual({
      globalProfileId: WORK_PROFILE,
      epicProfileId: WORK_PROFILE,
    });
  });

  it("opens from cached Codex rows during refetch with the same account at Send", async () => {
    setCodexProviderQuery("success", true);
    mountComposer(null, null);
    selectCodexHarness();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps the named Codex account when the list arrives during refetch after first input", async () => {
    setCodexProviderQuery("pending", false);
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    act(() => setCodexProviderQuery("success", true));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("keeps Send blocked after an uncached provider-list error until retry returns the named account", async () => {
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));

    const request = await submitShownProfile("codex-one");
    expect(
      payloadProfileId(request, [
        "chat",
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("codex-one");
  });

  it("holds a staged send on an uncached source error until the named account is available", async () => {
    setSandboxOfferedAgents(["codex"]);
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    expect(send.disabled).toBe(true);
    expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toBeUndefined();

    act(() => setCodexProviderQuery("success", false));
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() => {
      const send = Object.values(
        usePendingSandboxSendStore.getState().sends,
      ).at(0);
      expect(send?.settings.profileId).toBe("codex-one");
    });
  });

  it("allows a staged send without a source host while its provider list is unread", async () => {
    setComposerPlacementHostless(true);
    setSandboxOfferedAgents(["codex"]);
    updateProvidersQuery({
      providers: undefined,
      status: "error",
      fetching: false,
      stale: false,
    });
    mountComposer(null, null);
    selectCodexHarness();
    typeComposerContent();
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage(LANDING_SURFACE, STAGED_NEW_TARGET);
    });

    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Submit landing",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    await clickComposerSend();

    await waitFor(() =>
      expect(readStagedSandbox(LANDING_SURFACE)?.chatLaunch).toMatchObject({
        settings: { harnessId: "codex" },
      }),
    );
  });
});

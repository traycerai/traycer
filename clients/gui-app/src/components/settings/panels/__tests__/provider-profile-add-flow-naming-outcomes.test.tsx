import {
  MINTED_PROFILE_ID,
  PROFILE_RECORD_URL,
  profileNameTransport,
  ADD_FLOW_DEFAULTS,
  sameEmailRenameProfiles,
  createAddProfileNameAuthFixture,
  renderAddFlow,
  methodCount,
  pressAccount,
  renamedLabel,
  setEnabledActionDetails,
  mintedSignedInRow,
  heldByEnvironment,
} from "./provider-profile-add-flow-sign-in-outcomes-test-support";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";

/** On the naming step, names the profile "Personal", picks `color` and saves. */
function saveAsPersonal(color: string): void {
  fireEvent.change(screen.getByLabelText("Profile name"), {
    target: { value: "Personal" },
  });
  fireEvent.click(screen.getByRole("button", { name: `Use color ${color}` }));
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
}

describe("Add a profile around one sign-in", () => {
  it("says signed in when the profile color save fails without sign-in offers", async () => {
    const linked = mintedSignedInRow();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: false,
      profilesBefore: [],
      profilesAfter: [linked],
      outcome: null,
      echoedProfiles: [linked],
      failRecolor: true,
      freshlyLinkedProfile: true,
    });
    await pressAccount();
    await waitFor(() => {
      expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
        1,
      );
      expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
        1,
      );
      expect(methodCount(harness.messenger.calls, "providers.setEnabled")).toBe(
        1,
      );
    });

    expect(
      await screen.findByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeTruthy();
    expect(methodCount(harness.messenger.calls, "providers.setEnabled")).toBe(
      1,
    );
    expect(harness.created).not.toHaveBeenCalled();
  });

  it.each([true, "10.11"] as const)(
    "finishes a distinct-email sign-in without a naming step when offersSignIns is %s",
    async (offers) => {
      const row: ProviderProfile = {
        ...mintedSignedInRow(),
        identity: {
          email: "fresh@example.test",
          tier: "Team",
          accountUuid: null,
        },
        accentColor: PROVIDER_PROFILE_ACCENT_COLORS[0],
      };
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [],
        profilesAfter: [row],
        outcome:
          offers === true
            ? { kind: "signed-in", profileId: MINTED_PROFILE_ID }
            : null,
        echoedProfiles: [row],
        echoedExistingProfileId: null,
        seedCache: true,
      });
      await pressAccount();
      expect(
        screen.queryByText(
          "Local sign-in already uses this email. Name this profile so you can tell them apart.",
        ),
      ).toBeNull();
      await waitFor(() => {
        expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
      expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
        1,
      );
      expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
        1,
      );
    },
  );

  it.each([true, "10.11"] as const)(
    "names a same-email distinct profile through the real dialog with offersSignIns %s",
    async (offers) => {
      const { existing, created: signedIn } = sameEmailRenameProfiles();
      const created = offers === true ? heldByEnvironment(signedIn) : signedIn;
      const auth =
        offers === true
          ? await createAddProfileNameAuthFixture("accepted")
          : null;
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [existing],
        profilesAfter: [existing, created],
        outcome:
          offers === true
            ? { kind: "signed-in", profileId: MINTED_PROFILE_ID }
            : null,
        echoedProfiles: offers === true ? undefined : [existing, created],
        echoedExistingProfileId: null,
        seedCache: offers === true,
        authService: auth?.service ?? null,
        recordEnvironment: offers === true,
      });
      profileNameTransport.onAccepted = (name) =>
        harness.updateProfileName(MINTED_PROFILE_ID, name);
      await pressAccount();
      expect(
        await screen.findByText(
          "Local sign-in already uses this email. Name this profile so you can tell them apart.",
        ),
      ).toBeTruthy();
      if (offers === true) {
        expect(methodCount(harness.messenger.calls, "providers.list")).toBe(1);
        expect(
          methodCount(harness.messenger.calls, "providers.setEnabled"),
        ).toBe(0);
      }
      fireEvent.change(screen.getByLabelText("Profile name"), {
        target: { value: "Personal" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
      await waitFor(() => {
        expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(
          methodCount(harness.messenger.calls, "providers.setEnabled"),
        ).toBe(offers === true ? 0 : 1);
        if (offers === true) {
          expect(methodCount(harness.messenger.calls, "providers.list")).toBe(
            2,
          );
        }
      });
      expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
        1,
      );
      expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
        1,
      );
      expect(
        harness.calls
          .filter((call) => call.method === "providers.setEnabled")
          .map((call) => renamedLabel(call.params)),
      ).toEqual(offers === true ? [] : ["Personal"]);
      expect(auth?.requests ?? []).toEqual(
        offers === true
          ? [
              {
                url: PROFILE_RECORD_URL,
                method: "POST",
                body: JSON.stringify({ harnessId: "claude", name: "Personal" }),
              },
            ]
          : [],
      );
      expect(
        methodCount(harness.messenger.calls, "providers.cancelLogin"),
      ).toBe(0);
    },
  );

  it.each([true, "10.11"] as const)(
    "keeps the naming step open after a failed save and allows retry with offersSignIns %s",
    async (offers) => {
      const { existing, created: signedIn } = sameEmailRenameProfiles();
      const created = offers === true ? heldByEnvironment(signedIn) : signedIn;
      const auth =
        offers === true
          ? await createAddProfileNameAuthFixture("retry-once")
          : null;
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [existing],
        profilesAfter: [existing, created],
        outcome:
          offers === true
            ? { kind: "signed-in", profileId: MINTED_PROFILE_ID }
            : null,
        echoedProfiles: offers === true ? undefined : [existing, created],
        echoedExistingProfileId: null,
        renameFailures: offers === "10.11" ? 1 : 0,
        seedCache: offers === true,
        authService: auth?.service ?? null,
        recordEnvironment: offers === true,
      });
      profileNameTransport.onAccepted = (name) =>
        harness.updateProfileName(MINTED_PROFILE_ID, name);
      await pressAccount();
      await screen.findByText(
        "Local sign-in already uses this email. Name this profile so you can tell them apart.",
      );
      fireEvent.change(screen.getByLabelText("Profile name"), {
        target: { value: "Personal" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
      const retryMessage =
        offers === true
          ? "Couldn't rename profile."
          : "Couldn't save the name. Try again.";
      expect(await screen.findByText(retryMessage)).toBeTruthy();
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save profile" })).toBeTruthy();
      expect(harness.created).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
      await waitFor(() => {
        expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(
        harness.calls
          .filter((call) => call.method === "providers.setEnabled")
          .map((call) => renamedLabel(call.params)),
      ).toEqual(offers === true ? [] : ["Personal", "Personal"]);
      expect(auth?.requests ?? []).toEqual(
        offers === true
          ? [
              {
                url: PROFILE_RECORD_URL,
                method: "POST",
                body: JSON.stringify({ harnessId: "claude", name: "Personal" }),
              },
              {
                url: PROFILE_RECORD_URL,
                method: "POST",
                body: JSON.stringify({ harnessId: "claude", name: "Personal" }),
              },
            ]
          : [],
      );
    },
  );

  it("renames and recolors a same-email distinct profile in the environment that holds it", async () => {
    const { existing, created: signedIn } = sameEmailRenameProfiles();
    const created = heldByEnvironment(signedIn);
    const auth = await createAddProfileNameAuthFixture("accepted");
    const saveInEnvironment = vi
      .spyOn(auth.service, "setProfileRecordColor")
      .mockResolvedValue({ kind: "ok" });
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [existing],
      profilesAfter: [existing, created],
      outcome: { kind: "signed-in", profileId: MINTED_PROFILE_ID },
      seedCache: true,
      authService: auth.service,
      recordEnvironment: true,
    });
    profileNameTransport.onAccepted = (name) =>
      harness.updateProfileName(MINTED_PROFILE_ID, name);
    await pressAccount();
    expect(
      await screen.findByText(
        "Local sign-in already uses this email. Name this profile so you can tell them apart.",
      ),
    ).toBeTruthy();
    expect(harness.listsAfterAwait()).toBe(1);
    expect(methodCount(harness.messenger.calls, "providers.list")).toBe(1);
    const pickedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    expect(pickedColor).not.toBe(existing.accentColor);
    saveAsPersonal(pickedColor);

    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
    expect(saveInEnvironment.mock.calls.map(([, , change]) => change)).toEqual([
      { profileId: MINTED_PROFILE_ID, color: pickedColor },
    ]);
    expect(auth.requests).toEqual([
      {
        url: PROFILE_RECORD_URL,
        method: "POST",
        body: JSON.stringify({ harnessId: "claude", name: "Personal" }),
      },
    ]);
    // The color's save ends before the list is read again.
    await waitFor(() => {
      expect(harness.listsAfterAwait()).toBe(3);
      expect(methodCount(harness.messenger.calls, "providers.list")).toBe(3);
    });
    expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.cancelLogin")).toBe(
      0,
    );
  });

  it("renames and recolors a same-email distinct profile on the computer that alone has it", async () => {
    const { existing, created } = sameEmailRenameProfiles();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: "10.11",
      profilesBefore: [existing],
      profilesAfter: [existing, created],
      outcome: null,
      echoedProfiles: [existing, created],
      echoedExistingProfileId: null,
      seedCache: true,
    });
    await pressAccount();
    expect(
      await screen.findByText(
        "Local sign-in already uses this email. Name this profile so you can tell them apart.",
      ),
    ).toBeTruthy();
    const pickedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    expect(pickedColor).not.toBe(existing.accentColor);
    saveAsPersonal(pickedColor);

    // The color write is held, so both writes are seen before it is chosen.
    await waitFor(() => {
      expect(methodCount(harness.calls, "providers.setEnabled")).toBe(2);
    });
    harness.releaseRecolor();
    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      harness.calls
        .filter((call) => call.method === "providers.setEnabled")
        .map((call) => setEnabledActionDetails(call.params)),
    ).toEqual([
      { label: "Personal", accentColor: null },
      { label: null, accentColor: pickedColor },
    ]);
    expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.cancelLogin")).toBe(
      0,
    );
  });

  it("keeps a legacy authenticated profile name on the computer rename path", async () => {
    const { existing, created } = sameEmailRenameProfiles();
    const auth = await createAddProfileNameAuthFixture("forbidden");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [existing],
      profilesAfter: [existing, created],
      outcome: null,
      echoedProfiles: [existing, created],
      freshlyLinkedProfile: true,
      seedCache: true,
      authService: auth.service,
    });
    await pressAccount();
    expect(
      await screen.findByText(
        "Local sign-in already uses this email. Name this profile so you can tell them apart.",
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Personal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => {
      expect(
        harness.calls
          .filter((call) => call.method === "providers.setEnabled")
          .map((call) => setEnabledActionDetails(call.params)),
      ).toEqual([
        { label: "Personal", accentColor: null },
        // A profile only this computer has takes the previewed color.
        { label: null, accentColor: PROVIDER_PROFILE_ACCENT_COLORS[0] },
      ]);
    });
    harness.releaseRecolor();
    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(auth.requests).toEqual([]);
    expect(methodCount(harness.messenger.calls, "environment.status")).toBe(0);
    // The save scope reads the computer's binding once on mount, as it does under the app.
    expect(methodCount(harness.messenger.calls, "environment.host.read")).toBe(
      1,
    );
  });

  it.each([
    { reply: "unauthorized" as const, message: "Please sign in again." },
    {
      reply: "forbidden" as const,
      message: "You don't have permission to do that.",
    },
    {
      reply: "untyped-failure" as const,
      message: "Couldn't rename profile.",
    },
  ])(
    "shows the safe $reply name failure and keeps naming available",
    async ({ reply, message }) => {
      const { existing, created: signedIn } = sameEmailRenameProfiles();
      const created = heldByEnvironment(signedIn);
      const auth = await createAddProfileNameAuthFixture(reply);
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers: true,
        profilesBefore: [existing],
        profilesAfter: [existing, created],
        outcome: { kind: "signed-in", profileId: MINTED_PROFILE_ID },
        seedCache: true,
        authService: auth.service,
        recordEnvironment: true,
      });
      await pressAccount();
      expect(
        await screen.findByText(
          "Local sign-in already uses this email. Name this profile so you can tell them apart.",
        ),
      ).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Profile name"), {
        target: { value: "Personal" },
      });
      const listReadsBeforeSave = methodCount(
        harness.messenger.calls,
        "providers.list",
      );
      fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.queryByText("private response detail")).toBeNull();
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(
        screen.getByRole<HTMLInputElement>("textbox", {
          name: "Profile name",
        }).value,
      ).toBe("Personal");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" })
          .disabled,
      ).toBe(false);
      expect(harness.created).not.toHaveBeenCalled();
      expect(methodCount(harness.messenger.calls, "providers.setEnabled")).toBe(
        0,
      );
      expect(auth.requests).toEqual([
        {
          url: PROFILE_RECORD_URL,
          method: "POST",
          body: JSON.stringify({ harnessId: "claude", name: "Personal" }),
        },
      ]);
      await waitFor(() => {
        expect(
          methodCount(harness.messenger.calls, "providers.list"),
        ).toBeGreaterThan(listReadsBeforeSave);
      });
      expect(harness.created).not.toHaveBeenCalled();
      expect(methodCount(harness.messenger.calls, "providers.setEnabled")).toBe(
        0,
      );
    },
  );

  it("keeps the legacy local naming error sentence after a failed computer rename", async () => {
    const { existing, created } = sameEmailRenameProfiles();
    const auth = await createAddProfileNameAuthFixture("accepted");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [existing],
      profilesAfter: [existing, created],
      outcome: null,
      echoedProfiles: [existing, created],
      freshlyLinkedProfile: true,
      seedCache: true,
      failRename: true,
      authService: auth.service,
    });
    await pressAccount();
    expect(
      await screen.findByText(
        "Local sign-in already uses this email. Name this profile so you can tell them apart.",
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Personal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(
      await screen.findByText("Couldn't save the name. Try again."),
    ).toBeTruthy();
    expect(screen.queryByText("synthetic rename failure")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Profile name",
      }).value,
    ).toBe("Personal");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" })
        .disabled,
    ).toBe(false);
    expect(harness.created).not.toHaveBeenCalled();
    expect(
      harness.calls
        .filter((call) => call.method === "providers.setEnabled")
        .map((call) => renamedLabel(call.params)),
    ).toEqual(["Personal"]);
    expect(auth.requests).toEqual([]);
    expect(methodCount(harness.messenger.calls, "environment.status")).toBe(0);
    // The save scope reads the computer's binding once on mount, as it does under the app.
    expect(methodCount(harness.messenger.calls, "environment.host.read")).toBe(
      1,
    );
  });
});

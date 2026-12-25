import {
  openLinkMock,
  PROFILE_ID,
  UNREADABLE,
  MINTED_PROFILE_ID,
  PROFILE_RECORD_URL,
  profileNameTransport,
  ADD_FLOW_DEFAULTS,
  workProfile,
  sameEmailRenameProfiles,
  createAddProfileNameAuthFixture,
  renderAddFlow,
  LIST_KEY,
  listBody,
  methodCount,
  pressAccount,
  expectSignedInDecision,
  chooseSignedIn,
  setEnabledActionDetails,
  PICKED_COLOR,
  pickColorAndPressAccount,
  heldByEnvironment,
} from "./provider-profile-add-flow-sign-in-outcomes-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SIGN_IN_TEXT } from "@/components/providers/profile-sync-copy";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { createProfileRecordAuthFixture } from "@/components/providers/__tests__/profile-record-auth-fixture";
import {
  defaultScheduler,
  notifyManager,
  type QueryClient,
} from "@tanstack/react-query";

/** Notifies synchronously so the refetch reaches the dialog inside `act`. */
function stopOfferingSignIns(queryClient: QueryClient): void {
  notifyManager.setScheduler((notify) => notify());
  try {
    act(() => {
      queryClient.setQueryData(LIST_KEY, listBody(false, [], false));
    });
  } finally {
    notifyManager.setScheduler(defaultScheduler);
  }
}

describe("Add a profile around one sign-in", () => {
  it("titles the dialog Add a profile and offers Sign in when the list offers sign-ins", async () => {
    renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", { name: "Add a profile" }),
    ).toBeTruthy();
    const signIn = screen.getByRole("button", { name: "Sign in" });
    expect(within(signIn).getByText(SIGN_IN_TEXT)).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Add new Claude Code profile" }),
    ).toBeNull();
  });

  it("keeps today's title and Sign in when offersSignIns is false", async () => {
    renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: false,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Add new Claude Code profile",
      }),
    ).toBeTruthy();
    const signIn = screen.getByRole("button", { name: "Sign in" });
    expect(within(signIn).getByText(SIGN_IN_TEXT)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a profile" })).toBeNull();
  });

  it("keeps today's title and Sign in when offersSignIns is absent", async () => {
    renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: "absent",
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Add new Claude Code profile",
      }),
    ).toBeTruthy();
    const signIn = screen.getByRole("button", { name: "Sign in" });
    expect(within(signIn).getByText(SIGN_IN_TEXT)).toBeTruthy();
  });

  it("keeps today's Add dialog on a computer negotiating providers.list 10.11", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: "10.11",
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Add new Claude Code profile",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a profile" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    });
    const start = harness.calls.find(
      (call) => call.method === "providers.startLogin",
    );
    expect(start?.params).toMatchObject({
      profileId: null,
      createProfile: { label: "New profile" },
    });
    expect(start?.params).toHaveProperty("target", null);
  });

  it.each([true, "10.11"] as const)(
    "does not submit a pasted code again when Enter follows with offersSignIns %s",
    async (offers) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste: true,
        holdStart: true,
        holdAwait: true,
      });
      await pressAccount();
      expect(screen.queryByLabelText("Paste the code")).toBeNull();
      await waitFor(() => {
        expect(
          methodCount(harness.messenger.calls, "providers.startLogin"),
        ).toBe(1);
      });
      await act(async () => {
        harness.releaseStart();
        await Promise.resolve();
      });
      const input = await screen.findByLabelText("Paste the code");
      fireEvent.paste(input, {
        clipboardData: { getData: () => "abcd#1234" },
      });
      await waitFor(() => {
        expect(
          methodCount(harness.messenger.calls, "providers.submitLoginCode"),
        ).toBe(1);
      });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(
        methodCount(harness.messenger.calls, "providers.submitLoginCode"),
      ).toBe(1);
      expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
        1,
      );
      expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
        1,
      );
    },
  );

  it.each([
    {
      label: "CLI on a new host",
      startMinor: 7,
      acceptsCode: true,
      codePaste: false,
      visible: true,
    },
    {
      label: "server on a new host",
      startMinor: 7,
      acceptsCode: false,
      codePaste: true,
      visible: false,
    },
    {
      label: "unknown attempt on a new host",
      startMinor: 7,
      acceptsCode: null,
      codePaste: true,
      visible: false,
    },
    {
      label: "older host",
      startMinor: 5,
      acceptsCode: null,
      codePaste: true,
      visible: true,
    },
  ] as const)(
    "uses the attempted route for $label",
    async ({ startMinor, acceptsCode, codePaste, visible }) => {
      renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        harness: "antigravity",
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste,
        startMinor,
        acceptsCode,
        holdAwait: true,
      });
      await pressAccount();
      await screen.findByText("Approve sign-in in your browser");
      expect(screen.queryByRole("textbox", { name: /code/i }) !== null).toBe(
        visible,
      );
    },
  );

  it.each([
    ["a plain Google code", "4/0AbCdEf-gh_IjKl"],
    [
      "the full callback URL",
      "http://localhost:51121/oauth-callback?state=s1&code=4/0AbCd-ef&scope=email%20profile",
    ],
  ])(
    "sends %s unchanged from the real Antigravity Add dialog",
    async (_name, value) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        harness: "antigravity",
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste: true,
        holdAwait: true,
      });
      await pressAccount();
      fireEvent.paste(await screen.findByRole("textbox", { name: /code/i }), {
        clipboardData: { getData: () => value },
      });
      await waitFor(() => {
        expect(
          harness.messenger.calls
            .filter((call) => call.method === "providers.submitLoginCode")
            .map((call) => call.params),
        ).toMatchObject([{ providerId: "antigravity", code: value }]);
      });
    },
  );

  it.each([true, "10.11"] as const)(
    "copies the active sign-in link from the real Add dialog with offersSignIns %s",
    async (offers) => {
      const clipboardDescriptor = Object.getOwnPropertyDescriptor(
        navigator,
        "clipboard",
      );
      const writeText = vi.fn((_value: string) => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      try {
        const harness = renderAddFlow({
          ...ADD_FLOW_DEFAULTS,
          offers,
          profilesBefore: [],
          profilesAfter: [],
          outcome: null,
          holdAwait: true,
        });
        await pressAccount();
        const copyButton = await screen.findByRole("button", {
          name: /Copy sign-in link/,
        });
        await act(async () => {
          fireEvent.click(copyButton);
          await Promise.resolve();
        });
        expect(writeText).toHaveBeenCalledWith("https://example.test/sign-in");
        expect(
          methodCount(harness.messenger.calls, "providers.startLogin"),
        ).toBe(1);
      } finally {
        if (clipboardDescriptor === undefined) {
          Reflect.deleteProperty(navigator, "clipboard");
        } else {
          Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
        }
      }
    },
  );

  it.each([true, "10.11"] as const)(
    "opens the active sign-in link from the real Add dialog with offersSignIns %s",
    async (offers) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste: true,
        holdAwait: true,
      });
      await pressAccount();
      const openButton = await screen.findByRole("button", {
        name: /Open browser/,
      });
      expect(screen.getByText("Didn't return automatically?")).toBeTruthy();
      expect(openLinkMock).toHaveBeenCalledWith(
        "https://example.test/sign-in",
        "auth",
        null,
      );
      const callsBeforeClick = openLinkMock.mock.calls.length;
      fireEvent.click(openButton);
      expect(openLinkMock).toHaveBeenCalledTimes(callsBeforeClick + 1);
      expect(openLinkMock).toHaveBeenLastCalledWith(
        "https://example.test/sign-in",
        "auth",
        null,
      );
      expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
        1,
      );
    },
  );

  it.each([true, "10.11"] as const)(
    "cancels an in-progress sign-in through providers.cancelLogin with offersSignIns %s",
    async (offers) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste: true,
        submitOutcome: "noActiveLogin",
        holdAwait: true,
      });
      await pressAccount();
      const input = await screen.findByLabelText("Paste the code");
      fireEvent.paste(input, {
        clipboardData: { getData: () => "abcd#1234" },
      });
      await waitFor(() => {
        expect(
          methodCount(harness.messenger.calls, "providers.submitLoginCode"),
        ).toBe(1);
      });
      expect(
        await screen.findByRole("button", { name: "Cancel sign-in" }),
      ).toHaveProperty("disabled", false);
      fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      await waitFor(() => {
        expect(
          methodCount(harness.messenger.calls, "providers.cancelLogin"),
        ).toBe(1);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("names the signed-in profile that the list already has, then chooses it", async () => {
    const row = workProfile();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [row],
      profilesAfter: [row],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
    });
    await pressAccount();
    const decisionReads = await expectSignedInDecision(harness);
    await chooseSignedIn(harness, decisionReads);
  });

  it("names a signed-in profile that arrives on the re-read", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      seedCache: true,
    });
    await pressAccount();
    const decisionReads = await expectSignedInDecision(harness);
    expect(decisionReads).toBe(1);
    await chooseSignedIn(harness, decisionReads);
    expect(methodCount(harness.messenger.calls, "providers.list")).toBe(2);
  });

  it("reads providers.list once when the signed-in profile already has the chosen accent", async () => {
    const row: ProviderProfile = {
      ...workProfile(),
      accentColor: "#ef4444",
    };
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [row],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      seedCache: true,
    });
    await pressAccount();
    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(methodCount(harness.messenger.calls, "providers.list")).toBe(1);
    expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.startLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.cancelLogin")).toBe(
      0,
    );
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
  });

  it("selects a restored existing profile without changing its color", async () => {
    const signedIn = heldByEnvironment({
      ...workProfile(),
      aliases: ["broker-record"],
    });
    const signedOut = {
      ...signedIn,
      auth: { ...signedIn.auth, status: "unauthenticated" as const },
    };
    const success = vi.spyOn(toast, "success");
    try {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        harness: "antigravity",
        offers: true,
        profilesBefore: [signedOut],
        profilesAfter: [signedIn],
        outcome: {
          kind: "signed-in",
          profileId: "broker-record",
          restoredExisting: true,
        },
        seedCache: true,
        failRecolor: true,
      });
      await pickColorAndPressAccount(PICKED_COLOR);
      await waitFor(() => {
        expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(success).toHaveBeenCalledWith("Signed in to Work");
      expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
      expect(screen.queryByText(/profile color could not be saved/)).toBeNull();
    } finally {
      success.mockRestore();
    }
  });

  it("waits for the restored row before selecting or reporting it", async () => {
    const row = heldByEnvironment({
      ...workProfile(),
      aliases: ["broker-record"],
    });
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      harness: "antigravity",
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: {
        kind: "signed-in",
        profileId: "broker-record",
        restoredExisting: true,
      },
    });
    await pickColorAndPressAccount(PICKED_COLOR);
    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(harness.created).not.toHaveBeenCalled();
    harness.listProfiles([row]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(harness.created).toHaveBeenCalledWith(PROFILE_ID),
    );
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
  });

  it("explains that sign-out must finish before retrying", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      harness: "antigravity",
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: {
        kind: "target-refused",
        reason: "profile-sign-out-in-progress",
      },
    });
    await pressAccount();
    expect(
      await screen.findByText(
        "This account is still signing out. Try again in a moment.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/profile color could not be saved/)).toBeNull();
    expect(harness.created).not.toHaveBeenCalled();
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
  });

  it("says signed in when the profile color save fails after sign-in", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      seedCache: true,
      failRecolor: true,
    });
    await pressAccount();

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

  it("says signed in when the profile color save fails after naming", async () => {
    const { existing, created: signedIn } = sameEmailRenameProfiles();
    const created = heldByEnvironment(signedIn);
    const auth = await createAddProfileNameAuthFixture("accepted");
    const saveInEnvironment = vi
      .spyOn(auth.service, "setProfileRecordColor")
      .mockResolvedValue({ kind: "failed", mayHaveLanded: false });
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
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Personal" },
    });
    const pickedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    expect(pickedColor).not.toBe(created.accentColor);
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${pickedColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));

    expect(
      await screen.findByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeTruthy();
    expect(saveInEnvironment.mock.calls.map(([, , change]) => change)).toEqual([
      { profileId: MINTED_PROFILE_ID, color: pickedColor },
    ]);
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
    expect(harness.created).not.toHaveBeenCalled();
  });

  it("keeps the dialog it opened when a refetch stops offering sign-ins", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", { name: "Add a profile" }),
    ).toBeTruthy();

    stopOfferingSignIns(harness.queryClient);

    expect(screen.getByRole("heading", { name: "Add a profile" })).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Add new Claude Code profile" }),
    ).toBeNull();
  });

  it("rereads sign-in offers when the Add dialog reopens", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
    });
    expect(
      await screen.findByRole("heading", { name: "Add a profile" }),
    ).toBeTruthy();
    stopOfferingSignIns(harness.queryClient);

    act(() => {
      useProviderProfileAddFlowStore.getState().close();
    });
    act(() => {
      useProviderProfileAddFlowStore
        .getState()
        .openForHarness("claude", null, harness.created);
    });

    expect(
      await screen.findByRole("heading", {
        name: "Add new Claude Code profile",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a profile" })).toBeNull();
  });
});

describe("the color an added profile is saved in", () => {
  const [PREVIEWED_COLOR, GIVEN_COLOR] = PROVIDER_PROFILE_ACCENT_COLORS;

  /** A signed-in profile only this computer has. */
  const COMPUTER_ROW: ProviderProfile = {
    ...workProfile(),
    profileId: MINTED_PROFILE_ID,
    accentColor: GIVEN_COLOR,
  };
  /** One the environment holds, in the color it gave the profile. */
  const ENVIRONMENT_ROW = heldByEnvironment(COMPUTER_ROW);

  /** Signs `row` in through the Add dialog, on a computer that `offers` sign-ins or not. */
  async function addProfile(input: {
    readonly offers: boolean;
    readonly row: ProviderProfile;
    readonly pickedColor: string | null;
  }) {
    const auth = await createProfileRecordAuthFixture(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    );
    const saveInEnvironment = vi
      .spyOn(auth.service, "setProfileRecordColor")
      .mockResolvedValue({ kind: "ok" });
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: input.offers,
      profilesBefore: [],
      profilesAfter: [input.row],
      outcome: { kind: "signed-in", profileId: MINTED_PROFILE_ID },
      // An older list names a new profile by echoing it in the sign-in answer.
      echoedProfiles: input.offers ? undefined : [input.row],
      echoedExistingProfileId: input.offers ? undefined : null,
      seedCache: true,
      authService: auth.service,
    });
    if (input.pickedColor === null) await pressAccount();
    else await pickColorAndPressAccount(input.pickedColor);
    const computerColorSaves = () =>
      harness.calls
        .filter((call) => call.method === "providers.setEnabled")
        .map((call) => setEnabledActionDetails(call.params));
    return { harness, saveInEnvironment, computerColorSaves };
  }

  it("is left to the environment when none was picked", async () => {
    const added = await addProfile({
      offers: true,
      row: ENVIRONMENT_ROW,
      pickedColor: null,
    });

    await waitFor(() =>
      expect(added.harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID),
    );
    expect(added.saveInEnvironment).not.toHaveBeenCalled();
    expect(added.computerColorSaves()).toEqual([]);
  });

  it("is the picked one, saved in the environment that holds the profile", async () => {
    const added = await addProfile({
      offers: true,
      row: ENVIRONMENT_ROW,
      pickedColor: PICKED_COLOR,
    });

    await waitFor(() =>
      expect(added.harness.created).toHaveBeenCalledWith(MINTED_PROFILE_ID),
    );
    expect(added.saveInEnvironment.mock.calls).toEqual([
      [
        expect.objectContaining({
          environmentId: "environment-profile-fixture",
        }),
        "claude",
        { profileId: MINTED_PROFILE_ID, color: PICKED_COLOR },
        expect.any(AbortSignal),
      ],
    ]);
    expect(added.computerColorSaves()).toEqual([]);
  });

  it.each([
    {
      saved: "the picked one",
      offers: true,
      pickedColor: PICKED_COLOR,
      color: PICKED_COLOR,
    },
    {
      saved: "the preview, outside an environment",
      offers: false,
      pickedColor: null,
      color: PREVIEWED_COLOR,
    },
    {
      saved: "the preview, where sign-ins are offered",
      offers: true,
      pickedColor: null,
      color: PREVIEWED_COLOR,
    },
  ])(
    "is $saved, saved on the computer for a sign-in only it has",
    async ({ offers, pickedColor, color }) => {
      const added = await addProfile({
        offers,
        row: COMPUTER_ROW,
        pickedColor,
      });

      await waitFor(() =>
        expect(added.computerColorSaves()).toEqual([
          { label: null, accentColor: color },
        ]),
      );
      expect(added.saveInEnvironment).not.toHaveBeenCalled();
    },
  );
});

import {
  PROFILE_ID,
  MINTED_PROFILE_ID,
  DID_NOT_FINISH,
  UNREADABLE,
  SIGNED_IN,
  ALREADY_SIGNED_IN,
  LIST_KEY,
  type ListResponse,
  type AwaitResponse,
  ADD_FLOW_DEFAULTS,
  workProfile,
  createAddProfileNameAuthFixture,
  projectedWorkProfile,
  listBody,
  renderAddFlow,
  methodCount,
  loginHolderId,
  startCreateProfile,
  pressAccount,
  expectSignedInDecision,
  chooseSignedIn,
  expectAddDidNotFinish,
  mintedSignedInRow,
  ADD_MISFITS,
  nothingChanged,
} from "./provider-profile-add-flow-sign-in-outcomes-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  RetryableTransportError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger } from "@/lib/logger";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";

vi.mock("@/lib/providers/provider-ambient-auth", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/providers/provider-ambient-auth")
    >();
  return { ...actual, AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS: 20 };
});

describe("Add a profile around one sign-in", () => {
  async function startApproval() {
    await pressAccount();
    fireEvent.paste(await screen.findByLabelText("Paste the code"), {
      clipboardData: { getData: () => "abcd#1234" },
    });
    await screen.findByText("Checking approval…");
  }

  it.each([
    "hidden",
    "same tick",
    "running",
    "readers",
    "pending profile",
  ] as const)(
    "resumes the same Claude sign-in when Settings returns (%s)",
    async (when) => {
      const first = Promise.withResolvers<AwaitResponse>();
      const next = Promise.withResolvers<AwaitResponse>();
      const success = nothingChanged({
        kind: "signed-in",
        profileId: PROFILE_ID,
      });
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        reactStrictMode: true,
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome: { kind: "signed-in", profileId: PROFILE_ID },
        codePaste: true,
        ownership: true,
        awaitAnswers: [first.promise, next.promise, success],
      });
      await startApproval();
      if (when === "readers") {
        await act(async () => {
          first.resolve({
            ...nothingChanged(null),
            installation: {
              kind: "waiting-for-readers",
              count: 1,
              admissionId: "reader-handle",
            },
          });
          await first.promise;
        });
        await screen.findByText(/Waiting for 1 agent/);
        await waitFor(() =>
          expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(2),
        );
      } else if (when === "pending profile") {
        await act(async () => {
          first.resolve(nothingChanged({ kind: "waiting-for-profile" }));
          await first.promise;
        });
        await screen.findByText(PERSON_NOTICE_TEXT.waiting);
      }
      harness.setHostVisible(false);
      if (when === "same tick" || when === "running")
        harness.setHostVisible(true);
      if (when === "running") {
        await waitFor(() =>
          expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(2),
        );
        expect(screen.getByText("Checking approval…")).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Cancel sign-in" }),
        ).toHaveProperty("disabled", false);
      }
      harness.listProfiles([workProfile()]);
      await act(async () => {
        first.resolve(success);
        next.resolve(success);
        await next.promise;
      });
      if (when !== "same tick" && when !== "running")
        harness.setHostVisible(true);
      await screen.findByText(SIGNED_IN);
      expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
      const waits = harness.calls.filter(
        (call) => call.method === "providers.awaitLogin",
      );
      expect(waits).toHaveLength(when === "readers" ? 3 : 2);
      expect(waits.at(-1)?.params).toEqual(waits.at(-2)?.params);
      if (when === "readers")
        expect(waits.at(-1)?.params).toMatchObject({
          profileId: "reader-handle",
          lastSeenReaderCount: 1,
        });
      expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
      expect(methodCount(harness.calls, "providers.cancelLogin")).toBe(0);
    },
  );

  it("keeps waiting after the connection drops and sees the account installed later", async () => {
    const lost = Promise.withResolvers<AwaitResponse>();
    const pending = Promise.withResolvers<AwaitResponse>();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      reactStrictMode: true,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
      codePaste: true,
      ownership: true,
      awaitAnswers: [lost.promise, pending.promise],
    });
    await startApproval();
    await act(async () => {
      lost.reject(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "Connection ended",
          requestId: "lost-wait",
          method: "providers.awaitLogin",
          fatalDetails: null,
        }),
      );
      await Promise.resolve();
    });
    harness.reconnect();
    await waitFor(() =>
      expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(2),
    );
    expect(screen.getByText("Checking approval…")).toBeTruthy();
    harness.listProfiles([workProfile()]);
    await act(async () => {
      pending.resolve(
        nothingChanged({ kind: "signed-in", profileId: PROFILE_ID }),
      );
      await pending.promise;
    });
    await screen.findByText(SIGNED_IN);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(harness.calls, "providers.cancelLogin")).toBe(0);
  });

  const interrupted = {
    ...ADD_FLOW_DEFAULTS,
    reactStrictMode: true,
    offers: false,
    profilesBefore: [],
    profilesAfter: [],
    outcome: null,
    codePaste: true,
    ownership: true,
  };

  it.each(["Add", "Sign in again"])(
    "%s can cancel a retry after the previous release finished while hidden",
    async (mode) => {
      const release = Promise.withResolvers<{ cancelled: true }>();
      const first = Promise.withResolvers<AwaitResponse>();
      const retry = Promise.withResolvers<AwaitResponse>();
      const h = renderAddFlow({
        ...interrupted,
        ...(mode === "Add" ? {} : { reauth: mintedSignedInRow() }),
        cancelReply: release.promise,
        awaitAnswers: [first.promise, retry.promise],
      });
      const paste = async () => {
        fireEvent.paste(await screen.findByLabelText("Paste the code"), {
          clipboardData: { getData: () => "abcd#1234" },
        });
        await screen.findByText("Checking approval…");
      };
      if (mode === "Add") await pressAccount();
      await paste();
      await act(async () => {
        first.resolve(nothingChanged(null));
        await first.promise;
      });
      await screen.findByRole("button", { name: "Retry" });
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.cancelLogin")).toBe(1),
      );
      h.setHostVisible(false);
      await act(async () => {
        release.resolve({ cancelled: true });
        await release.promise;
      });
      await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
      h.setHostVisible(true);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await paste();
      const cancel = screen.getByRole("button", { name: "Cancel sign-in" });
      expect(cancel).toHaveProperty("disabled", false);
      fireEvent.click(cancel);
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.cancelLogin")).toBe(2),
      );
      const holders = (method: string) =>
        h.calls
          .filter((c) => c.method === method)
          .map((c) => loginHolderId(c.params));
      const starts = holders("providers.startLogin");
      expect(starts).toEqual([expect.any(String), expect.any(String)]);
      expect(starts[1]).not.toBe(starts[0]);
      expect(holders("providers.cancelLogin")).toEqual(starts);
      await act(async () => {
        retry.resolve(nothingChanged(null));
        await retry.promise;
      });
    },
  );

  it.each(["hidden", "removed"])(
    "handles a late start when Settings is %s",
    async (when) => {
      const h = renderAddFlow({
        ...interrupted,
        holdStart: true,
        holdAwait: true,
      });
      await pressAccount();
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.startLogin")).toBe(1),
      );
      if (when === "hidden") h.setHostVisible(false);
      else h.unmount();
      act(() => {
        h.releaseStart();
      });
      await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
      if (when === "removed") {
        expect(methodCount(h.calls, "providers.cancelLogin")).toBe(1);
        return;
      }
      h.setHostVisible(true);
      expect(methodCount(h.calls, "providers.cancelLogin")).toBe(0);
      await screen.findByLabelText("Paste the code");
      expect(methodCount(h.calls, "providers.startLogin")).toBe(1);
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.awaitLogin")).toBe(1),
      );
    },
  );

  it("offers Retry without replaying a start whose reply was lost", async () => {
    const h = renderAddFlow({
      ...interrupted,
      startFailure: new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Connection ended",
        requestId: "lost-start",
        method: "providers.startLogin",
        fatalDetails: null,
      }),
    });
    await pressAccount();
    await screen.findByText(/Sign-in did not start/);
    expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(methodCount(h.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(h.calls, "providers.cancelLogin")).toBe(1);
  });

  it.each(["during", "after"])(
    "settles a paste answered %s a hidden interval without resending it",
    async (when) => {
      const submit = Promise.withResolvers<{ outcome: "accepted" }>();
      const first = Promise.withResolvers<AwaitResponse>();
      const h = renderAddFlow({
        ...interrupted,
        awaitAnswers: [first.promise, nothingChanged(null)],
        submit: submit.promise,
      });
      await pressAccount();
      fireEvent.paste(await screen.findByLabelText("Paste the code"), {
        clipboardData: { getData: () => "abcd#1234" },
      });
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.submitLoginCode")).toBe(1),
      );
      h.setHostVisible(false);
      await act(async () => {
        first.resolve(nothingChanged(null));
        if (when === "during") submit.resolve({ outcome: "accepted" });
        await first.promise;
      });
      h.setHostVisible(true);
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.awaitLogin")).toBe(2),
      );
      if (when === "after")
        await act(async () => {
          submit.resolve({ outcome: "accepted" });
          await submit.promise;
        });
      await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
      expect(screen.queryByText("Sending the code…")).toBeNull();
      await expectAddDidNotFinish(h);
      expect(methodCount(h.calls, "providers.submitLoginCode")).toBe(1);
    },
  );

  it("can close setup while a color save is waiting without cancelling the account", async () => {
    const h = renderAddFlow({
      ...interrupted,
      offers: true,
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
    });
    await pressAccount();
    await expectSignedInDecision(h);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      h.releaseRecolor();
    });
    await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
    expect(methodCount(h.calls, "providers.cancelLogin")).toBe(0);
    expect(methodCount(h.calls, "providers.setEnabled")).toBe(1);
    expect(h.created).not.toHaveBeenCalled();
  });

  it("finishes a profile whose color was saved while hidden", async () => {
    const h = renderAddFlow({
      ...interrupted,
      offers: true,
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
    });
    await pressAccount();
    await expectSignedInDecision(h);
    h.setHostVisible(false);
    act(() => {
      h.releaseRecolor();
    });
    await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
    h.setHostVisible(true);
    await waitFor(() => expect(h.created).toHaveBeenCalledWith(PROFILE_ID), {
      timeout: 1500,
    });
    expect(h.created).toHaveBeenCalledTimes(1);
    expect(methodCount(h.calls, "providers.setEnabled")).toBe(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["sending", "verifying"])(
    "sends one cancellation during %s and ignores late replies",
    async (when) => {
      const submit = Promise.withResolvers<{ outcome: "accepted" }>();
      const answer = Promise.withResolvers<AwaitResponse>();
      const h = renderAddFlow({
        ...interrupted,
        offers: true,
        awaitAnswers: [answer.promise],
        submit: submit.promise,
      });
      await pressAccount();
      fireEvent.paste(await screen.findByLabelText("Paste the code"), {
        clipboardData: { getData: () => "abcd#1234" },
      });
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.submitLoginCode")).toBe(1),
      );
      if (when === "verifying") {
        await act(async () => {
          submit.resolve({ outcome: "accepted" });
          await submit.promise;
        });
        await screen.findByText("Checking approval…");
      }
      expect(
        screen.getByRole("button", { name: "Cancel sign-in" }),
      ).toHaveProperty("disabled", false);
      fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
      await waitFor(() =>
        expect(methodCount(h.calls, "providers.cancelLogin")).toBe(1),
      );
      await act(async () => {
        submit.resolve({ outcome: "accepted" });
        answer.resolve(
          nothingChanged({ kind: "signed-in", profileId: PROFILE_ID }),
        );
        await answer.promise;
      });
      await waitFor(() => expect(h.queryClient.isMutating()).toBe(0));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.created).not.toHaveBeenCalled();
      expect(methodCount(h.calls, "providers.setEnabled")).toBe(0);
    },
  );

  it.each(["hidden", "rejected", "unconfirmed"] as const)(
    "lets a Claude approval be retried after the wait was %s",
    async (end) => {
      const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
      onTestFinished(() => {
        warn.mockRestore();
      });
      const answer = Promise.withResolvers<AwaitResponse>();
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        reactStrictMode: true,
        offers: false,
        profilesBefore: [],
        profilesAfter: [],
        outcome: null,
        codePaste: true,
        ownership: true,
        awaitAnswers: [answer.promise],
      });
      await startApproval();
      if (end === "hidden") {
        // Settings hides the same host's panel during a disconnect.
        harness.setHostVisible(false);
      }
      await act(async () => {
        // Let the hidden panel abort its wait before the host answers.
        await Promise.resolve();
        if (end === "rejected") answer.reject(new Error("request failed"));
        else answer.resolve(nothingChanged(null));
      });
      if (end === "hidden") harness.setHostVisible(true);
      await expectAddDidNotFinish(harness);
      expect(
        warn.mock.calls.filter(
          ([message]) => message === "[provider-login] flow failed",
        ),
      ).toHaveLength(1);
      if (end === "hidden")
        expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(2);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(methodCount(harness.calls, "providers.startLogin")).toBe(2),
      );
    },
  );

  it("closes as a completed sign-in when the signed-in id is not listed, without reading the list again", async () => {
    const auth = await createAddProfileNameAuthFixture("forbidden");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      authService: auth.service,
    });
    await pressAccount();

    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.listsAfterAwait()).toBe(1);
    expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
      1,
    );
    expect(methodCount(harness.messenger.calls, "providers.cancelLogin")).toBe(
      0,
    );
    expect(auth.requests).toEqual([]);
  });

  it.each([true, "10.11"] as const)(
    "shows the existing account without recoloring it when offersSignIns is %s",
    async (offers) => {
      const row = workProfile();
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers,
        profilesBefore: [row],
        profilesAfter: [row],
        outcome:
          offers === true
            ? { kind: "already-signed-in", profileId: PROFILE_ID }
            : null,
        echoedProfiles: [row],
        echoedExistingProfileId: PROFILE_ID,
      });
      await pressAccount();
      if (offers === true) {
        expect(await screen.findByText(ALREADY_SIGNED_IN)).toBeTruthy();
        expect(harness.listsAfterAwait()).toBe(1);
        expect(methodCount(harness.messenger.calls, "providers.list")).toBe(2);
        expect(
          screen.getByLabelText("Profile name").hasAttribute("disabled"),
        ).toBe(true);
        expect(
          screen.queryByRole("button", { name: "Save profile" }),
        ).toBeNull();
        expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "Use" }));
        await waitFor(() => {
          expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
        });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(harness.listsAfterAwait()).toBe(1);
        expect(methodCount(harness.messenger.calls, "providers.list")).toBe(2);
        expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
      } else {
        expect(
          await screen.findByText(/already uses this account/u),
        ).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
        expect(harness.created).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
        expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
        fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
        await waitFor(() => {
          expect(
            methodCount(harness.messenger.calls, "providers.startLogin"),
          ).toBe(2);
        });
        const retries = harness.calls.filter(
          (call) => call.method === "providers.startLogin",
        );
        expect(retries).toHaveLength(2);
        const retry = retries[1];
        expect(retry.params).toMatchObject({
          providerId: "claude-code",
          profileId: null,
          target: null,
        });
        expect(startCreateProfile(retry.params)).toEqual({
          label: "New profile",
          shareSkillsAndPlugins: true,
        });
      }
    },
  );

  it("starts another sign-in at once from an account that already has a profile", async () => {
    const row = workProfile();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [row],
      profilesAfter: [row],
      outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
    });
    await pressAccount();
    expect(await screen.findByText(ALREADY_SIGNED_IN)).toBeTruthy();
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with another" }),
    );
    await waitFor(() => {
      expect(methodCount(harness.calls, "providers.startLogin")).toBe(2);
    });
    const second = harness.calls.filter(
      (call) => call.method === "providers.startLogin",
    )[1];
    expect(startCreateProfile(second.params)).toEqual({
      label: "New profile",
      shareSkillsAndPlugins: true,
    });
    expect(harness.created).not.toHaveBeenCalled();
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
  });

  it("ends an already-signed-in id that is not listed on today's unfinished sign-in, never on a waiting sentence", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
    });
    await pressAccount();
    expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
    expect(harness.listsAfterAwait()).toBe(1);
    expect(harness.created).not.toHaveBeenCalled();
  });

  it("asks the host again, ending nowhere, when it has not named the profile", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: null,
      awaitAnswers: [
        nothingChanged({ kind: "waiting-for-profile" }),
        nothingChanged({ kind: "signed-in", profileId: PROFILE_ID }),
      ],
    });
    await pressAccount();

    expect(await screen.findByText(SIGNED_IN)).toBeTruthy();
    expect(methodCount(harness.messenger.calls, "providers.awaitLogin")).toBe(
      2,
    );
  });

  it.each(ADD_MISFITS)(
    "ends $label on today's unfinished sign-in when the old keys are empty",
    async ({ outcome }) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome,
        ownership: true,
      });
      await pressAccount();
      await expectAddDidNotFinish(harness);
    },
  );

  it.each(ADD_MISFITS)(
    "ends $label on today's unfinished sign-in when the old keys say signed in",
    async ({ outcome }) => {
      const signedIn = mintedSignedInRow();
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome,
        echoedProfiles: [signedIn],
        ownership: true,
      });
      await pressAccount();
      await expectAddDidNotFinish(harness);
    },
  );

  it("names a signed-in profile from the answer's own rows when the re-read does not", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      echoedProfiles: [workProfile()],
    });
    await pressAccount();
    const decisionReads = await expectSignedInDecision(harness);
    expect(decisionReads).toBe(1);
    expect(harness.queryClient.getQueryData(LIST_KEY)).toEqual(
      listBody(true, [], false),
    );
    await chooseSignedIn(harness, decisionReads);
    expect(harness.queryClient.getQueryData(LIST_KEY)).toEqual(
      listBody(true, [], false),
    );
  });

  it("does not offer naming for an already-signed-in profile from the answer's own rows", async () => {
    const auth = await createAddProfileNameAuthFixture("forbidden");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
      echoedProfiles: [workProfile()],
      authService: auth.service,
    });
    await pressAccount();
    expect(await screen.findByText(ALREADY_SIGNED_IN)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
    expect(harness.listsAfterAwait()).toBe(1);
    expect(harness.created).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
    expect(harness.queryClient.getQueryData(LIST_KEY)).toEqual(
      listBody(true, [], false),
    );
  });

  it("does not name a recovered outcome using the same id in a different environment's list", async () => {
    const row = workProfile();
    const auth = await createAddProfileNameAuthFixture("forbidden");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [row],
      outcome: { kind: "signed-in", profileId: row.profileId },
      listEnvironmentId: "different-environment",
      authService: auth.service,
    });
    await pressAccount();

    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(SIGNED_IN)).toBeNull();
    expect(harness.created).not.toHaveBeenCalled();
    expect(auth.requests).toEqual([]);
  });

  it("asks for an update when a record outcome lacks its environment", async () => {
    const row = workProfile();
    const auth = await createAddProfileNameAuthFixture("forbidden");
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [row],
      outcome: null,
      awaitAnswers: [
        {
          ...nothingChanged({ kind: "signed-in", profileId: row.profileId }),
          profileOutcomeEnvironmentId: undefined,
        },
      ],
      authService: auth.service,
    });
    await pressAccount();

    expect(await screen.findByText(HOST_UNSUPPORTED_MESSAGE)).toBeTruthy();
    expect(harness.created).not.toHaveBeenCalled();
    expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
    expect(auth.requests).toEqual([]);
  });

  it("names the profile after Retry when the re-read failed and then lists it", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      listFailuresAfterAwait: 1,
    });
    await pressAccount();
    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
    expect(screen.queryByText(SIGNED_IN)).toBeNull();
    expect(harness.listsAfterAwait()).toBe(1);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const decisionReads = await expectSignedInDecision(harness);
    expect(decisionReads).toBe(2);
    await chooseSignedIn(harness, decisionReads);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(harness.listsAfterAwait()).toBe(3);
  });

  it("closes as a completed sign-in after Retry when the re-read failed and the profile is still not listed", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      listFailuresAfterAwait: 1,
    });
    await pressAccount();
    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(harness.listsAfterAwait()).toBe(1);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.listsAfterAwait()).toBe(2);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
  });

  it("keeps the unreadable footer when Retry cannot read the list", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      listFailuresAfterAwait: 3,
    });
    await pressAccount();
    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(harness.listsAfterAwait()).toBe(1);
    const startsBeforeRetry = methodCount(
      harness.calls,
      "providers.startLogin",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.listsAfterAwait()).toBe(2);
    });
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(
      startsBeforeRetry,
    );
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.listsAfterAwait()).toBe(3);
    });
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(
      startsBeforeRetry,
    );
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
    expect(screen.queryByText(SIGNED_IN)).toBeNull();
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(harness.created).not.toHaveBeenCalled();
  });

  it.each(["Close", "Escape"] as const)(
    "closing a list-unread footer by %s sends no cancelLogin",
    async (how) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers: true,
        profilesBefore: [],
        profilesAfter: [],
        outcome: { kind: "signed-in", profileId: PROFILE_ID },
        listFailuresAfterAwait: 2,
      });
      await pressAccount();
      expect(await screen.findByText(UNREADABLE)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
      expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
      expect(screen.queryByText(SIGNED_IN)).toBeNull();
      if (how === "Escape") {
        fireEvent.keyDown(document, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: how }));
      }
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(methodCount(harness.calls, "providers.cancelLogin")).toBe(0);
      expect(harness.created).not.toHaveBeenCalled();
    },
  );

  it("reads no providers.list when Add a profile opens over a fresh cache", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
      seedCache: true,
    });
    expect(
      await screen.findByRole("heading", { name: "Add a profile" }),
    ).toBeTruthy();
    expect(harness.listCalls()).toBe(0);
  });

  it("reads no providers.list when today's Add dialog opens over a fresh cache", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: false,
      profilesBefore: [],
      profilesAfter: [],
      outcome: null,
      seedCache: true,
    });
    expect(
      await screen.findByRole("heading", {
        name: "Add new Claude Code profile",
      }),
    ).toBeTruthy();
    expect(harness.listCalls()).toBe(0);
  });

  it("refetches providers.list once when a sign-in answer carries state", async () => {
    const row = workProfile();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [row],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
      echoedProfiles: [row],
    });
    await pressAccount();
    const decisionReads = await expectSignedInDecision(harness);
    expect(decisionReads).toBe(1);
    expect(harness.queryClient.getQueryData(LIST_KEY)).toEqual(
      listBody(true, [row], false),
    );
    await chooseSignedIn(harness, decisionReads);
  });

  it("keeps offersSignIns after a signed-in echo misses the row and its refresh fails", async () => {
    const projected = projectedWorkProfile();
    const removedProfiles = [
      {
        providerId: "claude-code",
        profileId: "removed-work",
        aliases: ["old-work"],
      },
    ];
    const cacheSeed = {
      ...listBody(true, [projected], false),
      removedProfiles,
      futureKey: "kept",
    };
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [projected],
      profilesAfter: [],
      outcome: { kind: "signed-in", profileId: MINTED_PROFILE_ID },
      echoedProfiles: [],
      listFailuresAfterAwait: 1,
      seedCache: true,
      cacheSeed,
    });
    await pressAccount();
    expect(await screen.findByText(UNREADABLE)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Add a profile" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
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
    const cached = harness.queryClient.getQueryData<
      ListResponse & { readonly futureKey: string }
    >(LIST_KEY);
    if (cached === undefined)
      throw new Error("The provider list cache is missing");
    expect(cached.offersSignIns).toBe(true);
    expect(cached.removedProfiles).toEqual(removedProfiles);
    expect(cached.futureKey).toBe("kept");
  });
});

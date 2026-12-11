import {
  ADD_AS_NEW,
  clientMock,
  type RecordedCall,
  asksToRecordSignIn,
  BROWSER_WAIT,
  DID_NOT_FINISH,
  DIFFERENT_ACCOUNT,
  DUPLICATE_REASON,
  HOST_ID,
  listBody,
  methodCount,
  nothingChanged,
  NOT_CHANGED,
  PROFILE_ID,
  PROFILE_LABEL,
  REAUTH_DEFAULTS,
  renderReauth,
  SIGN_IN_AGAIN,
  SIGN_IN_TO_LABEL,
  SWITCH_ACCOUNT,
  UNPROVEN,
  workProfile,
} from "./provider-profile-sign-in-again-test-support";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { ProviderLoginProfileOutcome } from "@traycer/protocol/host/provider-schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { provider } from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { ProfileEditDialog } from "@/components/settings/panels/provider-profile-edit-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import {
  ENVIRONMENT_NOT_FOUND_SIGN_IN_REQUEST_REPLY,
  FORBIDDEN_SIGN_IN_REQUEST_REPLY,
  MOVE_ACCEPTANCE_CONFLICT_SIGN_IN_REQUEST_REPLY,
  noAnswerReply,
  RECORDED_SIGN_IN_REQUEST_REPLY,
  SIGN_IN_REQUEST_FIXTURE,
  UNAUTHORIZED_SIGN_IN_REQUEST_REPLY,
  type SignInRequestFetchReply,
} from "@traycer-clients/shared/test-fixtures/provider-sign-in-request-test-support";

const SIGN_IN_METHODS = [
  "providers.awaitLogin",
  "providers.startLogin",
] as const;

// `environment.host.read` is the save scope's binding read on mount.
const READS = new Set(["environment.host.read"]);

function recordedMethodNames(calls: readonly RecordedCall[]): string[] {
  return [...new Set(calls.map((call) => call.method))].sort();
}

function cancelHolderId(params: unknown): string | null {
  if (
    typeof params !== "object" ||
    params === null ||
    !("providerId" in params) ||
    !("holderId" in params) ||
    params.providerId !== "claude-code" ||
    typeof params.holderId !== "string" ||
    params.holderId.length === 0
  ) {
    return null;
  }
  return params.holderId;
}

function renderManage() {
  let listCalls = 0;
  const { client } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "providers.list": () => {
        listCalls += 1;
        return listBody(true);
      },
    },
  });
  clientMock.current = client;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_ID,
      "providers.list",
      { native: null },
    ),
    listBody(true),
  );
  const row = workProfile();
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ProfileEditDialog
          state={provider("claude-code", [row])}
          profile={row}
          profiles={[row]}
          canOauth
          oauthUnavailableHint={null}
          startInReauth={false}
          isLocalHost
          open
          onOpenChange={() => undefined}
          remainingProfilesAfterRemoval={[]}
          onSelectedProfileIdChange={() => undefined}
          profileEnablementAvailable
          profileEnablementPending={() => false}
          onSetProfileEnabled={() => undefined}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { listCalls: () => listCalls };
}

const REAUTH_MISFITS = [
  {
    label: "target-refused",
    outcome: { kind: "target-refused", reason: "not-authorized" },
  },
  {
    label: "staged-for-leave",
    outcome: { kind: "staged-for-leave", profileId: PROFILE_ID },
  },
] as const satisfies ReadonlyArray<{
  readonly label: string;
  readonly outcome: ProviderLoginProfileOutcome;
}>;

const SETTLED_CLOSE = [
  {
    name: "already-signed-in",
    outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
    sentence: DUPLICATE_REASON,
  },
  {
    name: "account-mismatch",
    outcome: { kind: "account-mismatch" },
    sentence: DIFFERENT_ACCOUNT,
  },
  {
    name: "account-unproven",
    outcome: { kind: "account-unproven" },
    sentence: UNPROVEN,
  },
] as const satisfies ReadonlyArray<{
  readonly name: string;
  readonly outcome: ProviderLoginProfileOutcome;
  readonly sentence: string;
}>;

describe("ProfileEditDialog startInReauth sign-in outcomes", () => {
  it("names the header Sign in again when offersSignIns is true", async () => {
    renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
    });
    expect(
      await screen.findByRole("dialog", { name: SIGN_IN_AGAIN }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: SIGN_IN_TO_LABEL })).toBeNull();
  });

  it.each([false, "absent"] as const)(
    "keeps today's Sign in to label header when offersSignIns is %s",
    async (offers) => {
      renderReauth({
        ...REAUTH_DEFAULTS,
        offers,
        outcome: null,
        holdAwait: false,
      });
      expect(
        await screen.findByRole("dialog", { name: SIGN_IN_TO_LABEL }),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: SIGN_IN_AGAIN })).toBeNull();
    },
  );

  it("shows the different-account sentence, Done, and Switch account", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: { kind: "account-mismatch" },
      holdAwait: false,
    });
    expect(await screen.findByText(DIFFERENT_ACCOUNT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SWITCH_ACCOUNT }));
    expect(screen.queryByRole("button", { name: ADD_AS_NEW })).toBeNull();
    expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    const flow = useProviderProfileAddFlowStore.getState();
    expect(flow.harnessId).toBe("claude");
    expect(flow.hostId).toBe(HOST_ID);
    expect(flow.switchSourceProfileId).toBe(PROFILE_ID);
    flow.onProfileCreated?.(PROFILE_ID);
    expect(harness.selected).toHaveBeenCalledWith(PROFILE_ID);
  });

  it("an unmatchable sign-in shows that it can't be matched and that the profile was not changed, offers Add as a new profile, and changes nothing", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: { kind: "account-unproven" },
      holdAwait: false,
    });
    expect(await screen.findByText(UNPROVEN)).toBeTruthy();
    expect(screen.getByText(NOT_CHANGED)).toBeTruthy();
    expect(screen.getByRole("button", { name: ADD_AS_NEW })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(harness.selected).not.toHaveBeenCalled();
    expect(harness.onOpenChange).not.toHaveBeenCalledWith(false);
    const name = screen.getByLabelText("Profile name");
    if (!(name instanceof HTMLInputElement)) {
      throw new Error("Profile name is not an input");
    }
    expect(name.value).toBe(PROFILE_LABEL);
    expect(recordedMethodNames(harness.calls)).toEqual([...SIGN_IN_METHODS]);
    expect(
      recordedMethodNames(harness.messenger.calls).filter(
        (method) => !READS.has(method),
      ),
    ).toEqual([...SIGN_IN_METHODS]);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(1);
  });

  it("asks the host again, ending nowhere, when it has not named the profile", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
      awaitAnswers: [
        nothingChanged({ kind: "waiting-for-profile" }),
        nothingChanged({ kind: "signed-in", profileId: PROFILE_ID }),
      ],
    });

    await waitFor(() => {
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(2);
  });

  it.each(REAUTH_MISFITS)(
    "ends $label on today's unfinished sign-in when the old keys are empty",
    async ({ outcome }) => {
      const harness = renderReauth({
        ...REAUTH_DEFAULTS,
        offers: true,
        outcome,
        holdAwait: false,
      });
      expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.queryByText(`Signed in as ${PROFILE_LABEL}`)).toBeNull();
      expect(
        screen.queryByText(`Already signed in as ${PROFILE_LABEL}`),
      ).toBeNull();
      expect(screen.queryByText(DIFFERENT_ACCOUNT)).toBeNull();
      expect(screen.queryByText(UNPROVEN)).toBeNull();
      expect(screen.queryByText(ADD_AS_NEW)).toBeNull();
      expect(harness.selected).not.toHaveBeenCalled();
      const cancel = harness.calls.find(
        (call) => call.method === "providers.cancelLogin",
      );
      expect(cancelHolderId(cancel?.params)).toEqual(expect.any(String));
    },
  );

  it.each(REAUTH_MISFITS)(
    "ends $label on today's unfinished sign-in when the old keys say signed in",
    async ({ outcome }) => {
      const harness = renderReauth({
        ...REAUTH_DEFAULTS,
        offers: true,
        outcome,
        holdAwait: false,
        echoedSignedIn: true,
      });
      expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.queryByText(`Signed in as ${PROFILE_LABEL}`)).toBeNull();
      expect(
        screen.queryByText(`Already signed in as ${PROFILE_LABEL}`),
      ).toBeNull();
      expect(screen.queryByText(DIFFERENT_ACCOUNT)).toBeNull();
      expect(screen.queryByText(UNPROVEN)).toBeNull();
      expect(screen.queryByText(ADD_AS_NEW)).toBeNull();
      expect(harness.selected).not.toHaveBeenCalled();
      const cancel = harness.calls.find(
        (call) => call.method === "providers.cancelLogin",
      );
      expect(cancelHolderId(cancel?.params)).toEqual(expect.any(String));
    },
  );

  it("reads no providers.list when Manage profile opens over a fresh cache", async () => {
    const harness = renderManage();
    expect(
      await screen.findByRole("dialog", { name: "Edit profile" }),
    ).toBeTruthy();
    expect(harness.listCalls()).toBe(0);
  });

  it("shows why an account the environment already holds is refused, not a failed sign-in", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
      holdAwait: false,
    });
    expect(await screen.findByText(DUPLICATE_REASON)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
    expect(screen.queryByText(ADD_AS_NEW)).toBeNull();
    expect(harness.selected).not.toHaveBeenCalled();
    expect(harness.cancelCount()).toBe(0);
  });

  it("records a matching 200 receipt and shows the existing signed-in state", async () => {
    const signedInToast = vi.spyOn(toast, "success");
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
      awaitAnswers: [
        asksToRecordSignIn(),
        nothingChanged({ kind: "signed-in", profileId: PROFILE_ID }),
      ],
    });
    harness.signInFetch.enqueue(RECORDED_SIGN_IN_REQUEST_REPLY);

    await waitFor(() => {
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(signedInToast).toHaveBeenCalledWith("Signed in to Work");
    expect(screen.queryByText(DID_NOT_FINISH)).toBeNull();
    const awaitCalls = harness.calls.filter(
      (call) => call.method === "providers.awaitLogin",
    );
    expect(awaitCalls).toHaveLength(2);
    expect(awaitCalls[1]?.params).toMatchObject({
      recordedOperationId: SIGN_IN_REQUEST_FIXTURE.operationId,
    });
    expect(harness.signInFetch.fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "a 403", reply: FORBIDDEN_SIGN_IN_REQUEST_REPLY },
    { name: "a 404", reply: ENVIRONMENT_NOT_FOUND_SIGN_IN_REQUEST_REPLY },
    { name: "no answer", reply: noAnswerReply() },
    { name: "a 401", reply: UNAUTHORIZED_SIGN_IN_REQUEST_REPLY },
  ] satisfies ReadonlyArray<{
    readonly name: string;
    readonly reply: SignInRequestFetchReply;
  }>)(
    "shows did-not-finish after recording ends on $name",
    async ({ reply }) => {
      const harness = renderReauth({
        ...REAUTH_DEFAULTS,
        offers: true,
        outcome: null,
        holdAwait: false,
        awaitAnswers: [asksToRecordSignIn()],
      });
      harness.signInFetch.enqueue(reply);

      expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
      expect(
        harness.calls.filter((call) => call.method === "providers.awaitLogin"),
      ).toHaveLength(1);
      expect(harness.signInFetch.fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("shows did-not-finish and stops after a duplicate id refusal", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
      awaitAnswers: [asksToRecordSignIn()],
    });
    harness.signInFetch.enqueue(MOVE_ACCEPTANCE_CONFLICT_SIGN_IN_REQUEST_REPLY);

    expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
    expect(
      harness.calls.filter((call) => call.method === "providers.awaitLogin"),
    ).toHaveLength(1);
    expect(harness.signInFetch.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows did-not-finish when the computer repeats its sign-in request", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
      awaitAnswers: [asksToRecordSignIn(), asksToRecordSignIn()],
    });
    harness.signInFetch.enqueue(RECORDED_SIGN_IN_REQUEST_REPLY);

    expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
    expect(
      harness.calls.filter((call) => call.method === "providers.awaitLogin"),
    ).toHaveLength(2);
    expect(harness.signInFetch.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the older computer's did-not-finish result without recording", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: false,
      awaitAnswers: [nothingChanged(null)],
    });

    expect(await screen.findByText(DID_NOT_FINISH)).toBeTruthy();
    const awaitCalls = harness.calls.filter(
      (call) => call.method === "providers.awaitLogin",
    );
    expect(awaitCalls).toHaveLength(1);
    expect(awaitCalls[0]?.params).not.toHaveProperty("recordedOperationId");
    expect(harness.signInFetch.fetchMock).not.toHaveBeenCalled();
  });

  it.each([false, "absent"] as const)(
    "hides the close button and ignores Escape while sign-in is waiting and offersSignIns is %s",
    async (offers) => {
      const harness = renderReauth({
        ...REAUTH_DEFAULTS,
        offers,
        outcome: null,
        holdAwait: true,
      });
      expect(await screen.findByText(BROWSER_WAIT)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(harness.onOpenChange).not.toHaveBeenCalled();
      expect(
        screen.getByRole("dialog", { name: SIGN_IN_TO_LABEL }),
      ).toBeTruthy();
      expect(harness.cancelCount()).toBe(0);
    },
  );

  it.each(SETTLED_CLOSE)(
    "closes from the close button on $name without providers.cancelLogin",
    async ({ outcome, sentence }) => {
      const harness = renderReauth({
        ...REAUTH_DEFAULTS,
        offers: true,
        outcome,
        holdAwait: false,
      });
      expect(await screen.findByText(sentence)).toBeTruthy();
      const close = screen.getByRole("button", { name: "Close" });
      fireEvent.click(close);
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
      expect(harness.cancelCount()).toBe(0);
      harness.closeDialog();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(harness.cancelCount()).toBe(0);
    },
  );

  it("hides the close button while a fact-true sign-in is still waiting", async () => {
    const harness = renderReauth({
      ...REAUTH_DEFAULTS,
      offers: true,
      outcome: null,
      holdAwait: true,
    });
    expect(await screen.findByText(BROWSER_WAIT)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: SIGN_IN_AGAIN })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(harness.cancelCount()).toBe(0);
  });
});

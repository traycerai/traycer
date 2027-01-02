import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation";
import type { SendEmailCodeFetchResult } from "@traycer-clients/shared/auth/send-email-code";
import type { UpdateUserEmailFetchResult } from "@traycer-clients/shared/auth/update-user-email";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { StrictMode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { OpenLink } from "@/lib/links/open-link";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";
import { profileResponse } from "@/lib/auth/__tests__/profile-response";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => bound.binding,
  useAuthService: () => {
    if (bound.binding === null) throw new Error("no binding");
    return bound.binding.auth;
  },
}));

const openLink = vi.hoisted(() => vi.fn<OpenLink>(() => Promise.resolve()));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));

import { ProfileSettingsPanel } from "@/components/settings/panels/profile-settings-panel";

const OLD = "ada@example.com";
const NEW = "new@example.com";
const ELSEWHERE = "elsewhere@example.com";
const WEBSITE = "https://auth.traycer.invalid/settings";

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;

function realSignIn(): RealSignInBinding {
  if (signIn === null) throw new Error("no sign-in");
  return signIn;
}

function client(): QueryClient {
  if (queryClient === null) throw new Error("no query client");
  return queryClient;
}

function account(id: string, email: string | null): AuthenticatedUser {
  return createAuthenticatedUserFixture({
    user: {
      ...createAuthenticatedUserFixture(undefined).user,
      id,
      email,
      avatarUrl: null,
    },
  });
}

/** A read of `user-a` that finds this address saved. */
function holds(email: string | null): AuthIdentityValidationResult {
  return { kind: "valid", user: account("user-a", email) };
}

const UNREADABLE: AuthIdentityValidationResult = { kind: "network-error" };

/**
 * What the server holds: the account it reads back, and its two writes. The
 * account is faked under the auth service, whose sharing of reads is part of
 * what is tested.
 */
function server() {
  const { auth, runnerHost } = realSignIn();
  return {
    read: vi
      .spyOn(runnerHost, "validateAuthTokenIdentity")
      .mockResolvedValue(holds(OLD)),
    send: vi.spyOn(auth, "sendEmailCode").mockResolvedValue({ kind: "sent" }),
    update: vi.spyOn(auth, "updateUserEmail").mockResolvedValue({ kind: "ok" }),
  };
}

async function renderPanel(mode: "plain" | "strict"): Promise<RenderResult> {
  const panel = (
    <RunnerHostProvider runnerHost={realSignIn().runnerHost}>
      <QueryClientProvider client={client()}>
        <ProfileSettingsPanel />
      </QueryClientProvider>
    </RunnerHostProvider>
  );
  const view = render(
    mode === "strict" ? <StrictMode>{panel}</StrictMode> : panel,
  );
  await screen.findByTestId("profile-email");
  return view;
}

function emailRow() {
  return within(screen.getByTestId("profile-email"));
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function addressField(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("textbox", { name: "New email" });
}

function codeField(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("textbox", { name: "Code" });
}

function type(field: HTMLInputElement, value: string): void {
  fireEvent.change(field, { target: { value } });
}

async function sendCodeTo(address: string): Promise<void> {
  type(addressField(), address);
  fireEvent.click(button("Send code"));
  await screen.findByRole("textbox", { name: "Code" });
}

/** Opens the form, has a code sent to `NEW` and types it. */
async function typeAChange(): Promise<void> {
  fireEvent.click(button("Change email"));
  await sendCodeTo(NEW);
  type(codeField(), "123456");
}

function submitChange(): void {
  fireEvent.click(
    within(screen.getByRole("form", { name: "Change email" })).getByRole(
      "button",
      { name: "Change email" },
    ),
  );
}

async function formClosed(): Promise<void> {
  await waitFor(() =>
    expect(screen.queryByRole("form", { name: "Change email" })).toBeNull(),
  );
}

function savesWaiting(): number {
  return client().getMutationCache().findAll({
    mutationKey: authMutationKeys.updateUserEmail(),
    status: "pending",
  }).length;
}

async function alertText(): Promise<string | null> {
  return (await screen.findByRole("alert")).textContent;
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: {
      // The app's hash: the default one re-keys the read of the user each time
      // the auth service in its key changes.
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
      mutations: { retry: false },
    },
  });
  openLink.mockClear();
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  queryClient?.clear();
  queryClient = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("changing the account's email", () => {
  it("sends a code to the new address, changes it, and reads the account again", async () => {
    const api = server();
    const success = vi.spyOn(toast, "success");
    await renderPanel("plain");

    fireEvent.click(button("Change email"));
    await sendCodeTo(`  ${NEW}  `);
    type(codeField(), "123456");
    api.read.mockResolvedValue(holds(NEW));
    submitChange();
    await formClosed();

    expect(api.send).toHaveBeenCalledExactlyOnceWith(NEW);
    expect(api.update).toHaveBeenCalledExactlyOnceWith(
      { email: NEW, code: "123456" },
      false,
    );
    expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
    expect(document.activeElement).toBe(button("Change email"));
    await waitFor(() => expect(emailRow().getByText(NEW)).toBeDefined());
  });

  it("does not take the old address back from a read that began before the change", async () => {
    const api = server();
    await renderPanel("plain");
    await typeAChange();
    const stale = Promise.withResolvers<AuthIdentityValidationResult>();
    api.read.mockClear();
    api.read.mockReturnValueOnce(stale.promise);
    fireEvent.click(button("Refresh"));
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(1));

    api.read.mockResolvedValue(holds(NEW));
    submitChange();
    // Answers after the change was made, with what was true before it.
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    stale.resolve(holds(OLD));
    await formClosed();

    await waitFor(() => expect(emailRow().getByText(NEW)).toBeDefined());
    expect(api.read).toHaveBeenCalledTimes(2);
  });

  async function askedToConfirm(mode: "plain" | "strict") {
    const api = server();
    api.update.mockResolvedValueOnce({ kind: "step-up-required" });
    vi.spyOn(realSignIn().auth, "requestStepUpChallenge").mockResolvedValue({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    });
    const view = await renderPanel(mode);
    await typeAChange();
    submitChange();
    const dialog = within(
      await screen.findByRole("dialog", { name: "Confirm it's you" }),
    );
    await dialog.findByText(`Enter the code we sent to ${OLD} to change it.`);
    return { api, dialog, view };
  }

  it.each(["plain", "strict"] as const)(
    "confirms who is asking, then makes the same change with that confirmation (%s mode)",
    async (mode) => {
      const { api, dialog } = await askedToConfirm(mode);
      const verify = vi
        .spyOn(realSignIn().auth, "verifyStepUpChallenge")
        .mockResolvedValue({ kind: "ok", response: { expires_in: 300 } });

      type(
        dialog.getByRole<HTMLInputElement>("textbox", { name: "Email code" }),
        "654321",
      );
      fireEvent.click(dialog.getByRole("button", { name: "Verify" }));
      await formClosed();

      expect(verify).toHaveBeenCalledExactlyOnceWith("654321");
      expect(api.update.mock.calls).toEqual([
        [{ email: NEW, code: "123456" }, false],
        [{ email: NEW, code: "123456" }, true],
      ]);
    },
  );

  it("ends the waiting change when the page goes away under the confirm", async () => {
    const { api, view } = await askedToConfirm("plain");
    expect(savesWaiting()).toBe(1);

    view.unmount();

    await waitFor(() => expect(savesWaiting()).toBe(0));
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it("asks nobody when the server wants a confirm after the page went away", async () => {
    const api = server();
    const answer = Promise.withResolvers<UpdateUserEmailFetchResult>();
    api.update.mockReturnValueOnce(answer.promise);
    const view = await renderPanel("plain");
    await typeAChange();
    submitChange();
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));

    view.unmount();
    expect(savesWaiting()).toBe(1);
    answer.resolve({ kind: "step-up-required" });

    await waitFor(() => expect(savesWaiting()).toBe(0));
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it("keeps what was typed, without a failure, when the confirmation is cancelled", async () => {
    const { api, dialog } = await askedToConfirm("plain");

    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(button("Cancel")).toHaveProperty("disabled", false),
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(addressField().value).toBe(NEW);
    expect(codeField().value).toBe("123456");
    submitChange();
    await formClosed();
    expect(api.update).toHaveBeenCalledTimes(2);
  });

  it("sends a person who can't read the saved inbox to the website", async () => {
    const { dialog } = await askedToConfirm("plain");

    fireEvent.click(
      dialog.getByRole("button", { name: "Change it on the website" }),
    );
    await waitFor(() =>
      expect(button("Cancel")).toHaveProperty("disabled", false),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(openLink).toHaveBeenCalledExactlyOnceWith(WEBSITE, "account", null);
  });

  it.each([
    {
      title: "the saved address in another case",
      address: " ADA@Example.COM ",
      line: "That's already your email.",
    },
    {
      title: "text with no @",
      address: "new.example.com",
      line: "Enter an email address.",
    },
  ])("asks for no code for $title", async ({ address, line }) => {
    const api = server();
    await renderPanel("plain");
    fireEvent.click(button("Change email"));

    type(addressField(), address);
    fireEvent.click(button("Send code"));

    expect(await alertText()).toBe(line);
    expect(api.send).not.toHaveBeenCalled();
  });

  it("asks for a new code once another address is typed, and changes to that one", async () => {
    const api = server();
    await renderPanel("plain");
    await typeAChange();

    type(addressField(), "other@example.com");

    expect(screen.queryByRole("textbox", { name: "Code" })).toBeNull();
    await sendCodeTo("other@example.com");
    expect(codeField().value).toBe("");
    type(codeField(), "222222");
    submitChange();
    await formClosed();
    expect(api.update).toHaveBeenCalledExactlyOnceWith(
      { email: "other@example.com", code: "222222" },
      false,
    );
  });

  it("keeps the typed code, selected, when a code is sent again to the same address", async () => {
    const api = server();
    await renderPanel("plain");
    await typeAChange();
    codeField().setSelectionRange(6, 6);
    button("Resend code").focus();

    fireEvent.click(button("Resend code"));

    await waitFor(() => expect(document.activeElement).toBe(codeField()));
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(codeField().value).toBe("123456");
    expect([codeField().selectionStart, codeField().selectionEnd]).toEqual([
      0, 6,
    ]);
  });

  it("asks for all six digits before it sends a change", async () => {
    const api = server();
    await renderPanel("plain");
    await typeAChange();

    type(codeField(), "12345");
    submitChange();

    expect(await alertText()).toBe("Enter the 6-digit code.");
    expect(api.update).not.toHaveBeenCalled();
  });

  it.each<{
    readonly kind: Exclude<SendEmailCodeFetchResult["kind"], "sent">;
    readonly line: string;
  }>([
    {
      kind: "not-sent",
      line: "No code was sent. Check the address, or wait 10 minutes and try again.",
    },
    { kind: "unauthorized", line: "Sign in again to change your email." },
    { kind: "network-error", line: "Couldn't send the code. Try again." },
  ])("says why no code came for $kind", async ({ kind, line }) => {
    const api = server();
    api.send.mockResolvedValue({ kind });
    await renderPanel("plain");
    fireEvent.click(button("Change email"));

    type(addressField(), NEW);
    fireEvent.click(button("Send code"));

    expect(await alertText()).toBe(line);
    expect(addressField().value).toBe(NEW);
    expect(screen.queryByRole("textbox", { name: "Code" })).toBeNull();
  });

  // `saved` is what the account holds: a refusal that cannot follow a change
  // that was made is believed without a read, whatever the account holds.
  it.each<{
    readonly kind: Exclude<
      UpdateUserEmailFetchResult["kind"],
      "ok" | "step-up-required"
    >;
    readonly saved: string;
    readonly reads: number;
    readonly line: string;
  }>([
    {
      kind: "address-in-use",
      saved: NEW,
      reads: 0,
      line: "That email address is already used by another Traycer account. Contact support to merge the accounts.",
    },
    {
      kind: "code-locked",
      saved: NEW,
      reads: 0,
      line: "Too many wrong codes. Wait 10 minutes, then press Resend code.",
    },
    {
      kind: "invalid-email",
      saved: NEW,
      reads: 0,
      line: "Traycer can't use that email address. Try another.",
    },
    {
      kind: "unauthorized",
      saved: NEW,
      reads: 0,
      line: "Sign in again to change your email.",
    },
    {
      kind: "code-wrong",
      saved: OLD,
      reads: 1,
      line: "That code is wrong. Check the email and try again.",
    },
    {
      kind: "code-expired",
      saved: OLD,
      reads: 1,
      line: "That code has expired. Press Resend code.",
    },
    {
      kind: "code-refused",
      saved: OLD,
      reads: 1,
      line: "That code is wrong or has expired. Try again, or press Resend code.",
    },
    {
      kind: "network-error",
      saved: OLD,
      reads: 1,
      line: "Couldn't reach Traycer to change your email. Try again.",
    },
  ])(
    "says why nothing changed for $kind",
    async ({ kind, saved, reads, line }) => {
      const api = server();
      api.update.mockResolvedValue({ kind });
      await renderPanel("plain");
      await typeAChange();
      api.read.mockClear();
      api.read.mockResolvedValue(holds(saved));

      submitChange();

      expect(await alertText()).toBe(line);
      expect(api.read).toHaveBeenCalledTimes(reads);
      expect(addressField().value).toBe(NEW);
      expect(codeField().value).toBe("123456");
    },
  );

  it("shows its own words when the app could not hand the change over", async () => {
    const api = server();
    api.update.mockRejectedValue(new Error("Error invoking remote method"));
    await renderPanel("plain");
    await typeAChange();

    submitChange();

    expect(await alertText()).toBe(
      "Couldn't reach Traycer to change your email. Try again.",
    );
  });

  it("counts a change whose answer was lost, once the account has the new address", async () => {
    const api = server();
    api.update.mockResolvedValue({ kind: "network-error" });
    const success = vi.spyOn(toast, "success");
    await renderPanel("plain");
    await typeAChange();

    api.read.mockResolvedValue(holds("New@Example.com"));
    submitChange();
    await formClosed();

    expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
  });

  it.each<"code-expired" | "code-wrong" | "code-refused">([
    "code-expired",
    "code-wrong",
    "code-refused",
  ])(
    "counts a change whose answer was lost when the next press gets %s and the account has the new address",
    async (kind) => {
      const api = server();
      api.update
        .mockResolvedValueOnce({ kind: "network-error" })
        .mockResolvedValueOnce({ kind });
      const success = vi.spyOn(toast, "success");
      await renderPanel("plain");
      await typeAChange();
      api.read.mockResolvedValue(UNREADABLE);
      submitChange();
      expect(await alertText()).toBe(
        "Couldn't reach Traycer to change your email. Try again.",
      );
      expect(success).not.toHaveBeenCalled();

      api.read.mockResolvedValue(holds(NEW));
      submitChange();
      await formClosed();

      expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
    },
  );

  it("says the account could not be refreshed when a made change cannot be read back", async () => {
    const api = server();
    const success = vi.spyOn(toast, "success");
    await renderPanel("plain");
    await typeAChange();

    api.read.mockResolvedValue(UNREADABLE);
    submitChange();
    await formClosed();

    expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
    expect(
      await screen.findByText("Couldn't refresh your account."),
    ).toBeDefined();
  });

  /** Submits a change, and holds the server's answer to it. */
  async function submittedAndUnanswered() {
    const api = server();
    const answer = Promise.withResolvers<UpdateUserEmailFetchResult>();
    api.update.mockReturnValueOnce(answer.promise);
    const success = vi.spyOn(toast, "success");
    const view = await renderPanel("plain");
    await typeAChange();
    submitChange();
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const succeed = async (): Promise<void> => {
      answer.resolve({ kind: "ok" });
      await waitFor(() => expect(savesWaiting()).toBe(0));
    };
    return { api, success, view, succeed };
  }

  it("tells a person who left the page that the change was made", async () => {
    const { success, view, succeed } = await submittedAndUnanswered();

    view.unmount();
    await succeed();

    expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
  });

  it("tells the next person on the window nothing of the last one's change", async () => {
    const { api, success, succeed } = await submittedAndUnanswered();

    api.read.mockResolvedValue({
      kind: "valid",
      user: account("user-b", "bea@example.com"),
    });
    await act(() => realSignIn().switchTo("user-b"));
    await succeed();

    expect(success).not.toHaveBeenCalled();
  });

  it("reads the account again when the window gets the focus back, and confirms with that address", async () => {
    const api = server();
    api.update.mockResolvedValueOnce({ kind: "step-up-required" });
    vi.spyOn(realSignIn().auth, "requestStepUpChallenge").mockResolvedValue({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    });
    await renderPanel("plain");

    api.read.mockResolvedValue(holds(ELSEWHERE));
    fireEvent.focus(window);
    await waitFor(() => expect(emailRow().getByText(ELSEWHERE)).toBeDefined());
    await typeAChange();
    submitChange();

    const dialog = within(
      await screen.findByRole("dialog", { name: "Confirm it's you" }),
    );
    expect(
      await dialog.findByText(
        `Enter the code we sent to ${ELSEWHERE} to change it.`,
      ),
    ).toBeDefined();
  });

  it("reads the account again when the form opens", async () => {
    const api = server();
    await renderPanel("plain");

    api.read.mockResolvedValue(holds(ELSEWHERE));
    fireEvent.click(button("Change email"));

    await waitFor(() => expect(emailRow().getByText(ELSEWHERE)).toBeDefined());
  });

  it("sends an account with no email to the website to add one", async () => {
    server().read.mockResolvedValue(holds(null));
    await renderPanel("plain");

    expect(emailRow().getByText("No email")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Change email" })).toBeNull();
    fireEvent.click(emailRow().getByRole("button", { name: "Add on website" }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      WEBSITE,
      "account",
      expect.anything(),
    );
  });

  it.each([
    { email: OLD, shown: OLD, control: "Change on website" },
    { email: null, shown: "No email", control: "Add on website" },
  ])(
    "offers $control, and no form, in a shell that can't change an email",
    async ({ email, shown, control }) => {
      Object.assign(realSignIn().runnerHost, { updateUserEmail: undefined });
      server().read.mockResolvedValue(holds(email));
      await renderPanel("plain");

      expect(emailRow().getByText(shown)).toBeDefined();
      expect(screen.queryByRole("button", { name: "Change email" })).toBeNull();
      fireEvent.click(emailRow().getByRole("button", { name: control }));

      expect(screen.queryByRole("form", { name: "Change email" })).toBeNull();
      expect(openLink).toHaveBeenCalledExactlyOnceWith(
        WEBSITE,
        "account",
        expect.anything(),
      );
    },
  );

  /**
   * Both presses before React renders again, as queued input can arrive. jsdom
   * has no implicit submission, so Enter is the form's submit.
   */
  function pressTwiceAtOnce(control: "Enter" | "click", name: string): void {
    const form = screen.getByRole("form", { name: "Change email" });
    const submit = within(form).getByRole("button", { name });
    act(() => {
      for (let count = 0; count < 2; count += 1) {
        if (control === "Enter") fireEvent.submit(form);
        else fireEvent.click(submit);
      }
    });
  }

  it.each(["Enter", "click"] as const)(
    "sends one code for two presses of Send code at once (%s)",
    async (control) => {
      const api = server();
      const answer = Promise.withResolvers<SendEmailCodeFetchResult>();
      api.send.mockReturnValueOnce(answer.promise);
      await renderPanel("plain");
      fireEvent.click(button("Change email"));
      type(addressField(), NEW);

      pressTwiceAtOnce(control, "Send code");
      answer.resolve({ kind: "sent" });

      await screen.findByRole("textbox", { name: "Code" });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(api.send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["Enter", "click"] as const)(
    "makes one change for two presses of Change email at once (%s)",
    async (control) => {
      const api = server();
      const answer = Promise.withResolvers<UpdateUserEmailFetchResult>();
      api.update.mockReturnValueOnce(answer.promise);
      const success = vi.spyOn(toast, "success");
      await renderPanel("plain");
      await typeAChange();

      pressTwiceAtOnce(control, "Change email");
      // The first press takes the typed code, so a second one would fail for
      // lack of it, in the form, while the change is being made.
      expect(
        client().getMutationCache().findAll({
          mutationKey: authMutationKeys.updateUserEmail(),
        }),
      ).toHaveLength(1);
      api.read.mockResolvedValue(holds(NEW));
      answer.resolve({ kind: "ok" });

      await formClosed();
      expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
    },
  );

  it("shows the next person nothing of what the last one typed", async () => {
    server();
    await renderPanel("plain");
    await typeAChange();
    const auth = realSignIn().auth;

    // Both in one commit, so the row never leaves the page between them.
    act(() => {
      client().setQueryData(
        authQueryKeys.user(auth),
        account("user-b", "bea@example.com"),
      );
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-b", userName: "Bea", email: "bea@example.com" },
          { userId: "user-b", username: "bea" },
          [],
        );
    });

    expect(emailRow().getByText("bea@example.com")).toBeDefined();
    expect(screen.queryByRole("form", { name: "Change email" })).toBeNull();
    expect(screen.queryByDisplayValue(NEW)).toBeNull();
    expect(screen.queryByDisplayValue("123456")).toBeNull();
  });
});

/** One request to change the email, as authn got it. */
interface ChangeRequest {
  readonly email: string;
  readonly bearer: string | null;
}

const RIGHT_CODE = "222222";
const WRONG_CODE = "111111";

const changeBodySchema = z.object({ email: z.string(), otp: z.string() });

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The credential of `user-a`'s confirm number `n`. */
function confirmCredential(n: number): string {
  return unsignedJwt({ id: "user-a", jti: `confirm-${n}` });
}

/**
 * Authn behind the real auth service and shell. It asks who it is unless a
 * request carries a confirm credential, and takes any it gave: holding each to
 * its address is the shell's part.
 */
function authn(): { readonly changes: ChangeRequest[] } {
  const changes: ChangeRequest[] = [];
  const given: string[] = [];
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = new URL(input instanceof Request ? input.url : input);
      switch (url.pathname) {
        case "/api/user/email-verification":
          return Promise.resolve(json(200, { success: true }));
        case "/api/v3/user/step-up/challenge":
          return Promise.resolve(json(200, { ok: true, expires_in: 600 }));
        case "/api/v3/user/step-up/verify": {
          const credential = confirmCredential(given.length + 1);
          given.push(credential);
          return Promise.resolve(
            json(200, {
              access_token: credential,
              token_type: "Bearer",
              expires_in: 300,
            }),
          );
        }
        case "/api/user/update-email": {
          const body = changeBodySchema.parse(
            JSON.parse(z.string().parse(init?.body)),
          );
          const bearer =
            new Headers(init?.headers)
              .get("Authorization")
              ?.replace("Bearer ", "") ?? null;
          changes.push({ email: body.email, bearer });
          if (bearer === null || !given.includes(bearer)) {
            return Promise.resolve(json(403, { reason: "step_up_required" }));
          }
          return Promise.resolve(
            body.otp === RIGHT_CODE
              ? json(200, { success: true })
              : json(400, { reason: "code_wrong" }),
          );
        }
        default:
          return Promise.resolve(profileResponse("user-a"));
      }
    },
  );
  return { changes };
}

async function confirm(): Promise<void> {
  const dialog = within(
    await screen.findByRole("dialog", { name: "Confirm it's you" }),
  );
  await dialog.findByText(`Enter the code we sent to ${OLD} to change it.`);
  type(
    dialog.getByRole<HTMLInputElement>("textbox", { name: "Email code" }),
    "654321",
  );
  fireEvent.click(dialog.getByRole("button", { name: "Verify" }));
}

describe("the confirm of an email change, through the shell", () => {
  /** Confirms for `NEW`, and has the change refused for a wrong code. */
  async function confirmedWithAWrongCode() {
    const { changes } = authn();
    const { runnerHost } = realSignIn();
    vi.spyOn(runnerHost, "validateAuthTokenIdentity").mockResolvedValue(
      holds(OLD),
    );
    const started = vi.spyOn(runnerHost, "requestStepUpChallenge");
    await renderPanel("plain");
    await typeAChange();
    type(codeField(), WRONG_CODE);
    submitChange();
    await confirm();
    expect(await alertText()).toBe(
      "That code is wrong. Check the email and try again.",
    );
    return { changes, started };
  }

  it("is started for the address in the form, and covers a second try at its code", async () => {
    const { changes, started } = await confirmedWithAWrongCode();

    type(codeField(), RIGHT_CODE);
    submitChange();
    await formClosed();

    expect(started).toHaveBeenCalledExactlyOnceWith("token-a", {
      kind: "email-change",
      email: NEW,
    });
    expect(changes).toEqual([
      { email: NEW, bearer: "token-a" },
      { email: NEW, bearer: confirmCredential(1) },
      { email: NEW, bearer: confirmCredential(1) },
    ]);
  });

  it("asks again for another address, and sends it no credential of the last one", async () => {
    const { changes, started } = await confirmedWithAWrongCode();
    changes.length = 0;

    type(addressField(), ELSEWHERE);
    await sendCodeTo(ELSEWHERE);
    type(codeField(), RIGHT_CODE);
    submitChange();
    await confirm();
    await formClosed();

    expect(started.mock.calls).toEqual([
      ["token-a", { kind: "email-change", email: NEW }],
      ["token-a", { kind: "email-change", email: ELSEWHERE }],
    ]);
    expect(changes).toEqual([
      { email: ELSEWHERE, bearer: "token-a" },
      { email: ELSEWHERE, bearer: confirmCredential(2) },
    ]);
  });
});

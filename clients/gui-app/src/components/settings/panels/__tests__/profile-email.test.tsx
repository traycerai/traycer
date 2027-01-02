import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { SendEmailCodeFetchResult } from "@traycer-clients/shared/auth/send-email-code";
import type { UpdateUserEmailFetchResult } from "@traycer-clients/shared/auth/update-user-email";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import type { OpenLink } from "@/lib/links/open-link";
import { authQueryKeys } from "@/lib/query-keys";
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

/** What the server holds: the account it reads back, and its two writes. */
function server() {
  const auth = realSignIn().auth;
  return {
    read: vi
      .spyOn(auth, "fetchAuthenticatedUser")
      .mockResolvedValue(account("user-a", OLD)),
    send: vi.spyOn(auth, "sendEmailCode").mockResolvedValue({ kind: "sent" }),
    update: vi.spyOn(auth, "updateUserEmail").mockResolvedValue({ kind: "ok" }),
  };
}

async function renderPanel(): Promise<void> {
  render(
    <RunnerHostProvider runnerHost={realSignIn().runnerHost}>
      <QueryClientProvider client={client()}>
        <ProfileSettingsPanel />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  await screen.findByTestId("profile-email");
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

async function alertText(): Promise<string | null> {
  return (await screen.findByRole("alert")).textContent;
}

beforeEach(async () => {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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
    await renderPanel();

    fireEvent.click(button("Change email"));
    await sendCodeTo(`  ${NEW}  `);
    type(codeField(), "123456");
    api.read.mockResolvedValue(account("user-a", NEW));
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
    await renderPanel();
    await typeAChange();
    const stale = Promise.withResolvers<AuthenticatedUser>();
    api.read.mockReturnValueOnce(stale.promise);
    fireEvent.click(button("Refresh"));
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));

    api.read.mockResolvedValue(account("user-a", NEW));
    submitChange();
    // Answers after the change was made, with what was true before it.
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    stale.resolve(account("user-a", OLD));
    await formClosed();

    await waitFor(() => expect(emailRow().getByText(NEW)).toBeDefined());
  });

  async function askedToConfirm() {
    const api = server();
    api.update.mockResolvedValueOnce({ kind: "step-up-required" });
    vi.spyOn(realSignIn().auth, "requestStepUpChallenge").mockResolvedValue({
      kind: "ok",
      response: { ok: true, expires_in: 600 },
    });
    await renderPanel();
    await typeAChange();
    submitChange();
    const dialog = within(
      await screen.findByRole("dialog", { name: "Confirm it's you" }),
    );
    await dialog.findByText(`Enter the code we sent to ${OLD} to change it.`);
    return { api, dialog };
  }

  it("confirms who is asking, then makes the same change with that confirmation", async () => {
    const { api, dialog } = await askedToConfirm();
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
  });

  it("keeps what was typed, without a failure, when the confirmation is cancelled", async () => {
    const { api, dialog } = await askedToConfirm();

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
    const { dialog } = await askedToConfirm();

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
    await renderPanel();
    fireEvent.click(button("Change email"));

    type(addressField(), address);
    fireEvent.click(button("Send code"));

    expect(await alertText()).toBe(line);
    expect(api.send).not.toHaveBeenCalled();
  });

  it("asks for a new code once another address is typed, and changes to that one", async () => {
    const api = server();
    await renderPanel();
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

  it("asks for all six digits before it sends a change", async () => {
    const api = server();
    await renderPanel();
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
    await renderPanel();
    fireEvent.click(button("Change email"));

    type(addressField(), NEW);
    fireEvent.click(button("Send code"));

    expect(await alertText()).toBe(line);
    expect(addressField().value).toBe(NEW);
    expect(screen.queryByRole("textbox", { name: "Code" })).toBeNull();
  });

  it.each<{
    readonly kind: Exclude<
      UpdateUserEmailFetchResult["kind"],
      "ok" | "step-up-required"
    >;
    readonly line: string;
  }>([
    {
      kind: "address-in-use",
      line: "That email address is already used by another Traycer account. Contact support to merge the accounts.",
    },
    {
      kind: "code-wrong",
      line: "That code is wrong. Check the email and try again.",
    },
    { kind: "code-expired", line: "That code has expired. Send a new one." },
    {
      kind: "code-locked",
      line: "Too many wrong codes. Wait 10 minutes, then send a new one.",
    },
    {
      kind: "code-refused",
      line: "That code is wrong or has expired. Try again, or send a new one.",
    },
    {
      kind: "invalid-email",
      line: "Traycer can't use that email address. Try another.",
    },
    { kind: "unauthorized", line: "Sign in again to change your email." },
    // The account read back still holds the old address.
    {
      kind: "network-error",
      line: "Couldn't reach Traycer to change your email. Try again.",
    },
  ])("says why nothing changed for $kind", async ({ kind, line }) => {
    const api = server();
    api.update.mockResolvedValue({ kind });
    await renderPanel();
    await typeAChange();

    submitChange();

    expect(await alertText()).toBe(line);
    expect(addressField().value).toBe(NEW);
    expect(codeField().value).toBe("123456");
  });

  it("shows its own words when the app could not hand the change over", async () => {
    const api = server();
    api.update.mockRejectedValue(new Error("Error invoking remote method"));
    await renderPanel();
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
    await renderPanel();
    await typeAChange();

    api.read.mockResolvedValue(account("user-a", "New@Example.com"));
    submitChange();
    await formClosed();

    expect(success).toHaveBeenCalledExactlyOnceWith("Changed your email");
  });

  it("sends an account with no email to the website to add one", async () => {
    server().read.mockResolvedValue(account("user-a", null));
    await renderPanel();

    expect(emailRow().getByText("No email")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Change email" })).toBeNull();
    fireEvent.click(emailRow().getByRole("button", { name: "Add on website" }));

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      WEBSITE,
      "account",
      expect.anything(),
    );
  });

  it("shows the next person nothing of what the last one typed", async () => {
    server();
    await renderPanel();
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

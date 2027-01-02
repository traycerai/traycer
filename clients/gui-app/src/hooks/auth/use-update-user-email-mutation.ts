import { useRef } from "react";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { SendEmailCodeFetchResult } from "@traycer-clients/shared/auth/send-email-code";
import type {
  UpdateUserEmailFetchResult,
  UserEmailChange,
} from "@traycer-clients/shared/auth/update-user-email";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  runStepUpProtectedAction,
  StepUpRequiredError,
  type StepUpCredential,
  type StepUpCredentialProvider,
} from "@/lib/auth/step-up-flow";
import { useAuthService } from "@/lib/host";
import { isSameEmail } from "@/lib/auth/same-email";
import { authMutationKeys } from "@/lib/query-keys";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";

const SEND_FAILED = "Couldn't send the code. Try again.";
const CHANGE_FAILED = "Couldn't reach Traycer to change your email. Try again.";

function sendRefusal(
  kind: Exclude<SendEmailCodeFetchResult["kind"], "sent">,
): string {
  switch (kind) {
    case "not-sent":
      return "No code was sent. Check the address, or wait 10 minutes and try again.";
    case "unauthorized":
      return "Sign in again to change your email.";
    case "network-error":
      return SEND_FAILED;
  }
}

function changeRefusal(
  kind: Exclude<UpdateUserEmailFetchResult["kind"], "ok" | "step-up-required">,
): string {
  switch (kind) {
    case "address-in-use":
      return "That email address is already used by another Traycer account. Contact support to merge the accounts.";
    case "code-wrong":
      return "That code is wrong. Check the email and try again.";
    case "code-expired":
      return "That code has expired. Send a new one.";
    case "code-locked":
      return "Too many wrong codes. Wait 10 minutes, then send a new one.";
    case "code-refused":
      return "That code is wrong or has expired. Try again, or send a new one.";
    case "invalid-email":
      return "Traycer can't use that email address. Try another.";
    case "unauthorized":
      return "Sign in again to change your email.";
    case "network-error":
      return CHANGE_FAILED;
  }
}

/** Emails a code to the new address. Fails with the line to show. */
export function useAuthSendEmailCode(): UseMutationResult<void, Error, string> {
  const auth = useAuthService();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.sendEmailCode(),
    mutationFn: (email: string, write: WritePress) =>
      onWritePress(write, "email.sendCode", SEND_FAILED, async () => {
        const { kind } = await auth.sendEmailCode(email);
        if (kind !== "sent") throw new Error(sendRefusal(kind));
      }),
  });
}

/**
 * Changes the account's email, asking who it is when the server wants to
 * know. One mutation covers both, so it stays pending under that dialog.
 * Fails with the line to show, or with the dialog's own cancellation.
 */
export function useAuthUpdateUserEmail(
  readChange: () => UserEmailChange,
  requestCredential: StepUpCredentialProvider,
): UseMutationResult<void, Error, void> {
  const auth = useAuthService();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const credentialRef = useRef<StepUpCredential | null>(null);
  const userId = useAuthStore(accountUserId);
  // A read that began before the change would bring the old address back.
  const readAccount = async (): Promise<AuthenticatedUser | null> => {
    const options = authUserQueryOptions(auth, true, userId);
    await queryClient.cancelQueries({ queryKey: options.queryKey });
    return queryClient
      .fetchQuery({ ...options, staleTime: 0 })
      .catch(() => null);
  };
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.updateUserEmail(),
    mutationFn: async (_variables: void, write: WritePress) => {
      const change = readChange();
      await runStepUpProtectedAction({
        getCredential: () => credentialRef.current,
        setCredential: (credential) => {
          credentialRef.current = credential;
        },
        requestCredential,
        action: (useStepUpCredential) =>
          onWritePress(write, "email.change", CHANGE_FAILED, async () => {
            // The call to the desktop's shell can fail as well as its request.
            const { kind } = await auth
              .updateUserEmail(change, useStepUpCredential)
              .catch((): UpdateUserEmailFetchResult => ({
                kind: "network-error",
              }));
            if (kind === "step-up-required") throw new StepUpRequiredError();
            if (kind === "ok") return;
            // The change may have been made, and only its answer lost.
            if (kind === "network-error") {
              const account = await readAccount();
              if (isSameEmail(change.email, account?.user.email ?? null))
                return;
            }
            throw new Error(changeRefusal(kind));
          }),
        nowMs: () => Date.now(),
      });
    },
    onSuccess: async () => {
      await readAccount();
    },
  });
}

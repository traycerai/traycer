import { useRef } from "react";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import { isSameEmail } from "@traycer-clients/shared/auth/same-email";
import type { SendEmailCodeFetchResult } from "@traycer-clients/shared/auth/send-email-code";
import type {
  UpdateUserEmailFetchResult,
  UserEmailChange,
} from "@traycer-clients/shared/auth/update-user-email";
import { useAuthRereadUser } from "@/hooks/auth/use-auth-user-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  writePressEnded,
  writePressTold,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  runStepUpProtectedAction,
  StepUpRequiredError,
  type StepUpCredential,
} from "@/lib/auth/step-up-flow";
import { useAuthService } from "@/lib/host";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";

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
      return "That code has expired. Press Resend code.";
    case "code-locked":
      return "Too many wrong codes. Wait 10 minutes, then press Resend code.";
    case "code-refused":
      return "That code is wrong or has expired. Try again, or press Resend code.";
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

// What a change that was made and lost its answer gets from then on: its code
// is spent. Only the account can tell it from a change that was never made.
const MAY_BE_MADE: ReadonlySet<UpdateUserEmailFetchResult["kind"]> = new Set([
  "network-error",
  "code-expired",
  "code-wrong",
  "code-refused",
]);

/**
 * Changes the account's email, asking who it is when the server wants to
 * know. That confirm is for this address alone. One mutation covers both, so
 * it stays pending under that dialog. It says itself that the change was made,
 * as its page may be gone by then. Fails with the line to show, or with the
 * dialog's own cancellation.
 */
export function useAuthUpdateUserEmail(
  readChange: () => UserEmailChange,
  requestCredential: (email: string) => Promise<StepUpCredential>,
): UseMutationResult<void, Error, void> {
  const auth = useAuthService();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const rereadUser = useAuthRereadUser();
  const credentialRef = useRef<StepUpCredential | null>(null);
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.updateUserEmail(),
    mutationFn: async (_variables: void, write: WritePress) => {
      const change = readChange();
      // The account, where it had to be read to know that the change was made.
      const account = await runStepUpProtectedAction({
        getCredential: () => credentialRef.current,
        setCredential: (credential) => {
          credentialRef.current = credential;
        },
        requestCredential: () => requestCredential(change.email),
        action: (useStepUpCredential) =>
          onWritePress(write, "email.change", CHANGE_FAILED, async () => {
            // The call to the desktop's shell can fail as well as its request.
            const { kind } = await auth
              .updateUserEmail(change, useStepUpCredential)
              .catch((): UpdateUserEmailFetchResult => ({
                kind: "network-error",
              }));
            if (kind === "step-up-required") throw new StepUpRequiredError();
            if (kind === "ok") return null;
            const held =
              MAY_BE_MADE.has(kind) && !writePressEnded(write)
                ? await rereadUser()
                : null;
            if (isSameEmail(change.email, held?.user.email ?? null))
              return held;
            throw new Error(changeRefusal(kind));
          }),
        nowMs: () => Date.now(),
      });
      // The address on screen is known to be the old one, so a read that
      // failed is asked for again, where the page says that it failed.
      if (
        account === null &&
        !writePressEnded(write) &&
        (await rereadUser()) === null
      )
        void queryClient.invalidateQueries({
          queryKey: authQueryKeys.user(auth),
        });
      if (writePressTold(write)) toast.success("Changed your email");
    },
  });
}

import { useMutation } from "@tanstack/react-query";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { hostedSignIn } from "@/lib/auth/hosted-flag";
import { signInAgain } from "@/lib/auth/hosted-sign-in";
import { useAuthService } from "@/lib/host";
import { authMutationKeys } from "@/lib/query-keys";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useRunnerHost } from "@/providers/use-runner-host";

export function useAuthSignInMutation() {
  const auth = useAuthService();
  const { tokenStore } = useRunnerHost();
  return useMutation({
    mutationKey: authMutationKeys.signIn(),
    mutationFn: () =>
      hostedSignIn() ? signInAgain(tokenStore) : auth.signIn(),
    // Only the gesture is recorded here: starting sign-in is not completing it,
    // and AuthService records how it ends.
    onMutate: () => {
      Analytics.getInstance().track(AnalyticsEvent.SignInStarted, {
        source: "direct_ui",
      });
    },
    onError: (error) => {
      toastFromAuthError(error, "Couldn't start sign-in.");
    },
  });
}

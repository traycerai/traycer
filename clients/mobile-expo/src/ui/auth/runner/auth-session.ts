import { dismissAuthSession, openAuthSessionAsync } from "expo-web-browser";
import { recordFailure, recordStep } from "../../../native/diagnostics/record";
import type {
  AuthSessionOpenResult,
  AuthSessionPluginSlice,
  ReturnSchemeRegistration,
} from "../../../../../mobile/src/auth-sheet";

/**
 * Opens `url` in the system sign-in sheet, which shares Safari's cookies and
 * passkeys, and resolves with the `<scheme>://` link that closed it, or null
 * when the person closed it. The system hands that link to this sheet alone,
 * so the scheme is not registered for the app: another installed Traycer app
 * may own it.
 */
export async function openForReturn(
  url: string,
  returnUrl: string,
): Promise<string | null> {
  // A second sheet is refused while one is up.
  dismissAuthSession();
  const result = await openAuthSessionAsync(url, returnUrl, {
    preferEphemeralSession: false,
  });
  return result.type === "success" ? result.url : null;
}

export const authSession: AuthSessionPluginSlice & ReturnSchemeRegistration = {
  async open({ url, callbackScheme }): Promise<AuthSessionOpenResult> {
    recordStep("Sign-in", "opening the approval page");
    const returned = await openForReturn(
      url,
      `${callbackScheme}://auth/callback`,
    ).catch((error: unknown) => {
      recordFailure("Sign-in", error);
      throw error;
    });
    recordStep(
      "Sign-in",
      returned === null
        ? "the approval page was closed"
        : "the approval page came back to the app",
    );
    return { outcome: returned === null ? "dismissed" : "callback" };
  },
  async close() {
    dismissAuthSession();
  },
  // Every page that returns is opened through `openForReturn`.
  hasReturnScheme: async () => ({ registered: true }),
};

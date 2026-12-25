import { useEffect, useRef, useState } from "react";
import type { LinkLoginDeepLinkDelivery } from "@traycer-clients/shared/platform/runner-host";
import {
  decideDeepLinkRouting,
  linkLoginAlreadySignedInMessage,
} from "@/lib/auth/link-login-deep-link-routing";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLinkLoginDeepLinkOutcomeStore } from "@/stores/auth/link-login-deep-link-outcome-store";
import { recordStep } from "../../native/diagnostics/record";
import { toast } from "../shell/toast";
import { authService, runnerHost } from "./session";

/** Signs in with a link code and keeps why it failed for the welcome screen. */
export async function redeemLinkCode(code: string): Promise<void> {
  const outcome = useLinkLoginDeepLinkOutcomeStore.getState();
  outcome.clear();
  const result = await authService.signInWithLinkCode(code);
  recordStep("Sign-in", `the link code ended as ${result.kind}`);
  switch (result.kind) {
    case "signed-in":
    // A newer attempt owns the screen now.
    case "superseded":
    // Approved, then not saved: the sign-in error already says so.
    case "failed":
      return;
    default:
      outcome.report(result.kind);
  }
}

/** Acts on a link code the system opened the app with. Mount it once. */
export function useIncomingLinkCodes(): void {
  const status = useAuthStore((state) => state.status);
  const [delivery, setDelivery] = useState<LinkLoginDeepLinkDelivery | null>(
    null,
  );
  const handled = useRef<number | null>(null);

  useEffect(() => {
    const subscription = runnerHost.linkLoginDeepLinks?.onLinkLoginCode(
      (arrived) => {
        recordStep("Sign-in", "a link code arrived from outside the app");
        setDelivery(arrived);
      },
    );
    return () => subscription?.dispose();
  }, []);

  useEffect(() => {
    if (delivery === null || handled.current === delivery.deliveryId) return;
    const routing = decideDeepLinkRouting(status);
    // A sign-in is under way. The code waits for it to settle.
    if (routing === "hold") return;
    handled.current = delivery.deliveryId;
    if (routing === "already-signed-in") {
      toast({ message: linkLoginAlreadySignedInMessage(status) });
      return;
    }
    void redeemLinkCode(delivery.code);
  }, [delivery, status]);

  // A verdict belongs to one attempt, and any newer one retires it.
  useEffect(() => {
    if (status !== "signed-out")
      useLinkLoginDeepLinkOutcomeStore.getState().clear();
  }, [status]);
}

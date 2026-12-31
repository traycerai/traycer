import { useEffect, useRef, type ReactNode } from "react";
import type { HostCredentialMintRequest } from "@traycer-clients/shared/host-transport/host-credential-mint-flow";
import type { MintHostCredentialFetchResult } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import { useHostBinding, useHostDirectory } from "@/lib/host";
import {
  resetHostCredentialProvisioning,
  setHostCredentialMintRunner,
  type HostCredentialMintRunnerOutcome,
} from "@/lib/auth/host-credential-provisioning";
import { appLogger, describeLogError } from "@/lib/logger";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Register one runner in the authenticated runtime. Transports share a
 * single mint per host in flight when its credential is missing. Provision
 * silently without OTP. Owners can revoke the delegated refresh family in
 * Devices & Sessions. On failure the host can use the connection's lease
 * until disconnect.
 */
export function HostCredentialProvisionProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const directory = useHostDirectory();
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  /**
   * Read at mint time rather than closed over, so a runner registered under one
   * identity cannot mint under another.
   */
  const identityRef = useRef(userId);

  useEffect(() => {
    const run = async (
      request: HostCredentialMintRequest,
    ): Promise<HostCredentialMintRunnerOutcome> => {
      const auth = binding?.auth ?? null;
      if (auth === null) {
        appLogger.info("Host credential mint skipped, no auth service bound", {
          hostId: request.hostId,
        });
        return { kind: "unavailable" };
      }
      // Best-effort: the directory names the machine so the Devices & Sessions
      // row is identifiable. A host we cannot name still gets a credential.
      const hostLabel = directory.findById(request.hostId)?.label ?? null;
      const identityAtStart = identityRef.current;
      try {
        const result = await auth.mintHostCredential({
          hostId: request.hostId,
          hostLabel,
          // The server falls back to the caller's user-agent platform. Correct
          // while every host is local; a remote host will need to report its own.
          platform: null,
        });
        if (identityRef.current !== identityAtStart) {
          // A successful mint already supersedes the old credential. Drop
          // the departing user's result before it reaches another user's
          // transport, even though the host also checks the token's owner.
          return { kind: "unavailable" };
        }
        if (result.kind !== "ok") {
          appLogger.info("Host credential mint refused", {
            hostId: request.hostId,
            result: result.kind,
          });
        }
        return toMintOutcome(result);
      } catch (error) {
        appLogger.warn("Host credential mint request threw", {
          hostId: request.hostId,
          error: describeLogError(error),
        });
        return { kind: "unavailable" };
      }
    };
    setHostCredentialMintRunner(run);
    return () => {
      setHostCredentialMintRunner(null);
    };
    // Re-registered whenever the binding or directory identity changes: the
    // runner must never close over a stale auth service, and swapping the
    // module's runner is a plain assignment that cannot disturb a mint already
    // in flight (the provisioning module holds that promise, not this effect).
  }, [binding, directory]);

  // A binding can survive sign-out. Reset on identity changes to keep a
  // pending mint from supplying the next user with the last user's token.
  useEffect(() => {
    identityRef.current = userId;
    resetHostCredentialProvisioning();
  }, [userId]);

  return <>{props.children}</>;
}

function toMintOutcome(
  result: MintHostCredentialFetchResult,
): HostCredentialMintRunnerOutcome {
  if (result.kind === "ok") {
    return {
      kind: "provisioned",
      token: result.response.token,
      refreshToken: result.response.refreshToken,
      // Relayed verbatim: neither is derivable from the token, and the host
      // needs both to order two credentials.
      familyId: result.response.familyId,
      provisionedAt: result.response.provisionedAt,
      expiresIn: result.response.expiresIn,
    };
  }
  // `superseded` (409) included deliberately: another client won the race, or
  // the host is registered to another account and every mint is refused, so
  // there is NOTHING to hand the host. Retrying here would mint again; `spent`
  // has the escalation ladder pace the next mint instead.
  return { kind: "spent" };
}

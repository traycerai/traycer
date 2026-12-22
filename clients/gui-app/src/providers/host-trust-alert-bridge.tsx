import { useEffect } from "react";
import {
  hostKeyPinMismatchToast,
  untrustedCertificateToast,
} from "@/lib/toast/channels";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * Main refuses the connection before delivering these events. Keep the
 * alert separate from key review so a transient notification cannot grant
 * trust or be the only way back to a blocked computer.
 *
 * Desktop-only by construction: the surfaces hang off the Electron preload
 * bridge, so on the web and mobile shells this resolves to `null` and mounts
 * nothing. Probed structurally for the same reason the windows bridge is - a
 * preload built before either surface existed must degrade to silence, not
 * throw.
 */
export function HostTrustAlertBridge(): null {
  const runnerHost = useRunnerHostOrNull();

  useEffect(() => {
    const bridge = resolveHostTrustBridge(runnerHost);
    if (bridge === null) return;
    const pin = bridge.hostKeyPin.onMismatch((entry) => {
      hostKeyPinMismatchToast(entry.hostId).warning(
        `Connection blocked because the key for ${entry.hostId} changed. Open Settings → Hosts to review it.`,
      );
    });
    const cert = bridge.certTrust.onPending((entry) => {
      untrustedCertificateToast(entry.hostname).warning(
        `${entry.hostname} was refused: its certificate is not trusted (${entry.error}). Add that certificate to this computer's system trust store to reach it.`,
      );
    });
    return () => {
      pin.dispose();
      cert.dispose();
    };
  }, [runnerHost]);

  return null;
}

interface HostKeyPinMismatchAlert {
  readonly hostId: string;
}

interface PendingCertificateAlert {
  readonly hostname: string;
  readonly error: string;
}

interface Disposable {
  dispose: () => void;
}

/** Only the two subscriptions, of everything the desktop platform bridge has. */
interface HostTrustBridge {
  readonly hostKeyPin: {
    onMismatch(handler: (entry: HostKeyPinMismatchAlert) => void): Disposable;
  };
  readonly certTrust: {
    onPending(handler: (entry: PendingCertificateAlert) => void): Disposable;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHostKeyPinSurface(
  value: unknown,
): value is HostTrustBridge["hostKeyPin"] {
  return isRecord(value) && typeof value.onMismatch === "function";
}

function isCertTrustSurface(
  value: unknown,
): value is HostTrustBridge["certTrust"] {
  return isRecord(value) && typeof value.onPending === "function";
}

function resolveHostTrustBridge(runnerHost: unknown): HostTrustBridge | null {
  if (!isRecord(runnerHost)) return null;
  const platform: unknown = Reflect.get(runnerHost, "platform");
  if (!isRecord(platform)) return null;
  const hostKeyPin = platform.hostKeyPin;
  const certTrust = platform.certTrust;
  if (!isHostKeyPinSurface(hostKeyPin) || !isCertTrustSurface(certTrust)) {
    return null;
  }
  return { hostKeyPin, certTrust };
}

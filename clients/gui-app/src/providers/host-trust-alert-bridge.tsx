import { useEffect, useState, type ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  hostKeyPinMismatchToast,
  insecureConnectionToast,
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
    // Servers are refused one by one, so an open toast gains each new one and a
    // closed toast never comes back.
    const errorByHostname = new Map<string, string>();
    let closed = false;
    const markClosed = () => {
      closed = true;
    };
    const cert = bridge.certTrust.onPending((entry) => {
      if (closed) return;
      errorByHostname.set(entry.hostname, entry.error);
      toast.warning("Couldn't connect. Check your network.", {
        id: insecureConnectionToast.id,
        action: (
          <RefusedCertificatesInfo errorByHostname={new Map(errorByHostname)} />
        ),
        onAutoClose: markClosed,
        onDismiss: markClosed,
      });
    });
    return () => {
      pin.dispose();
      cert.dispose();
    };
  }, [runnerHost]);

  return null;
}

function RefusedCertificatesInfo(props: {
  readonly errorByHostname: ReadonlyMap<string, string>;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      {/* Radix closes a tooltip on a press and never opens one on a tap. */}
      <TooltipTrigger
        asChild
        onPointerDown={(event) => {
          event.preventDefault();
        }}
        onClick={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Error details"
          className="ml-auto shrink-0"
        >
          <InfoIcon />
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        align="end"
        className="flex-col items-start gap-1"
        data-over-toast
      >
        <span className="font-medium">Certificate not trusted</span>
        {[...props.errorByHostname].map(([hostname, error]) => (
          <span key={hostname}>
            {hostname} ({error})
          </span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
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

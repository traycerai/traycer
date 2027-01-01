import { useEffect, useState, type ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { insecureConnectionToast } from "@/lib/toast/channels";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

export function HostTrustAlertBridge(): null {
  const runnerHost = useRunnerHostOrNull();

  useEffect(() => {
    const bridge = resolveHostTrustBridge(runnerHost);
    if (bridge === null) return;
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

interface PendingCertificateAlert {
  readonly hostname: string;
  readonly error: string;
}

interface Disposable {
  dispose: () => void;
}

interface HostTrustBridge {
  readonly certTrust: {
    onPending(handler: (entry: PendingCertificateAlert) => void): Disposable;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
  const certTrust = platform.certTrust;
  if (!isCertTrustSurface(certTrust)) {
    return null;
  }
  return { certTrust };
}

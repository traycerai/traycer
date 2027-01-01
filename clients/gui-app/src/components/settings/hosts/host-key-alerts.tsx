import { HostNoticeBox } from "@/components/settings/panels/host-notice-box";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useId, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import type { BlockedHost } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";

export function HostKeyAlerts({ team }: { readonly team: boolean }): ReactNode {
  const runner = useRunnerHostOrNull();
  return (
    <>
      {runner?.temporaryHostKeys ? (
        <HostNoticeBox
          tone="note"
          testId="temporary-host-keys"
          alert={false}
          action={null}
        >
          This tab remembers computer keys until you reload or close it.
        </HostNoticeBox>
      ) : null}
      {team ? null : <BlockedComputers />}
    </>
  );
}

function BlockedComputers(): ReactNode {
  const { data } = useRegisteredHosts();
  if (!data?.blockedHosts?.length) return null;
  return (
    <div className="max-h-[60vh] space-y-2 overflow-y-auto">
      {data.blockedHosts.map((host) => (
        <HostKeyAlert key={host.hostId} host={host} />
      ))}
    </div>
  );
}

export function HostKeyAlert({
  host,
}: {
  readonly host: BlockedHost;
}): ReactNode {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-ui-sm"
    >
      <div className="flex flex-wrap items-center gap-3">
        <ShieldAlert
          aria-hidden
          className="size-5 shrink-0 text-warning-foreground"
        />
        <div className="min-w-0 flex-1 basis-40">
          <h2
            id={id}
            className="font-medium text-foreground [overflow-wrap:anywhere]"
          >
            {host.displayName || host.hostId}
          </h2>
          <p className="text-muted-foreground">
            Connection blocked. Traycer couldn’t verify this computer’s key.
          </p>
        </div>
      </div>
    </section>
  );
}

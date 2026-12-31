import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useId, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import type { BlockedHost } from "@traycer-clients/shared/host-client/remote-fetcher";
import { HostNoticeBox } from "@/components/settings/panels/host-notice-box";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useHostBinding } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { authMutationKeys, authQueryKeys } from "@/lib/query-keys";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

export function HostKeyAlerts({ team }: { readonly team: boolean }): ReactNode {
  const runner = useRunnerHostOrNull();
  if (!runner?.verifyHostKey) return null;
  return (
    <>
      {runner.temporaryHostKeys ? (
        <HostNoticeBox
          tone="note"
          testId="temporary-host-keys"
          alert={false}
          action={null}
        >
          This browser can’t save computer keys. This tab will forget them when
          you reload or close it.
        </HostNoticeBox>
      ) : null}
      {team ? null : (
        <BlockedComputers verify={runner.verifyHostKey.bind(runner)} />
      )}
    </>
  );
}

type Verify = (hostId: string, code: string) => Promise<boolean>;

function BlockedComputers({ verify }: { readonly verify: Verify }): ReactNode {
  const { data } = useRegisteredHosts();
  if (!data?.blockedHosts?.length) return null;
  return (
    <div className="max-h-[60vh] space-y-2 overflow-y-auto">
      {data.blockedHosts.map((host) => (
        <HostKeyAlert key={host.hostId} host={host} verify={verify} />
      ))}
    </div>
  );
}

export function HostKeyAlert({
  host,
  verify,
}: {
  readonly host: BlockedHost;
  readonly verify: Verify;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const [code, setCode] = useState("");
  const id = useId();
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const runner = useRunnerHostOrNull();
  const mutation = useMutation({
    mutationKey: authMutationKeys.verifyHostKey(host.hostId),
    mutationFn: (value: string) => verify(host.hostId, value),
    retry: false,
    onSuccess: async (accepted) => {
      if (!accepted) return;
      if (runner !== null) requestFleetRefresh(runner);
      void binding?.directory.refresh();
      await invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
    },
  });
  const command = host.staging
    ? "~/.traycer/cli/staging/bin/traycer host status"
    : "traycer host status";
  const value = code.trim().toUpperCase();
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
            Connection blocked.{" "}
            {host.canVerify
              ? "This computer’s key changed."
              : "Traycer couldn’t verify this computer’s key."}
          </p>
        </div>
        {host.canVerify ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={expanded}
            disabled={mutation.isPending}
            onClick={() => {
              setExpanded(!expanded);
              setCode("");
              mutation.reset();
            }}
          >
            {expanded ? "Cancel" : "Verify key"}
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <form
          className="space-y-2 border-t border-warning/30 pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!mutation.isPending) mutation.mutate(value);
          }}
        >
          <p>
            Continue only if you expected the key to change. Run this command on
            the other computer and paste its verification code here.
          </p>
          <code className="block select-text rounded-md bg-background/70 px-2 py-1.5 font-mono text-ui-xs [overflow-wrap:anywhere]">
            {command}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1 basis-48">
              <Input
                aria-label="Verification code"
                autoComplete="off"
                font="mono"
                placeholder="Verification code"
                value={code}
                readOnly={mutation.isPending}
                onChange={(event) => {
                  setCode(event.target.value);
                  mutation.reset();
                }}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={!value || mutation.isPending}
            >
              Review key
              {mutation.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="host-key-review-pending"
                  variant={undefined}
                />
              ) : null}
            </Button>
          </div>
          {mutation.isError || mutation.data === false ? (
            <p role="alert">
              The connection is still blocked. Check the code and try again.
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}

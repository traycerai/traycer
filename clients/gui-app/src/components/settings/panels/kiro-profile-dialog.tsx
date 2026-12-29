import { useId, useRef, useState, type ReactNode } from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { useQueryClient } from "@tanstack/react-query";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { kiroProfileAvailable } from "@/components/providers/provider-signin-availability";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { providersMutationKeys } from "@/lib/query-keys";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useSetProviderProfileApiKey } from "@/hooks/providers/use-set-provider-profile-api-key-mutation";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { LocalProviderSignInDialog } from "./local-provider-sign-in-dialog";

// A new report can arrive while creation or terminal sign-in waits in the host queue.
function useKiroProfileAdmission(
  hostId: string,
): () => Promise<HostDispatchAdmission> {
  const queryClient = useQueryClient();
  return () =>
    Promise.resolve({
      signal: guardHostDispatch(AbortSignal.any([]), () => {
        const report = queryClient.getQueryState<
          ResponseOfMethod<HostRpcRegistry, "providers.list">
        >(providersListQueryKey(hostId));
        if (report?.status !== "success") return false;
        const current = report.data?.providers.find(
          (provider) => provider.providerId === "kiro",
        );
        return (
          current !== undefined &&
          kiroProfileAvailable(current) &&
          readHostMethodSupport(hostId, "providers.createKiroProfile") === true
        );
      }),
      release: () => {},
    });
}

function useKiroComputerName(hostId: string): string {
  const pick = useEnvironmentPick();
  const personalName = usePersonalHostName();
  return computerNameFromLabel(
    pick.kind === "local" ? pick.hostName : personalName,
    hostId,
  );
}

interface KiroSignInProps {
  readonly canStart: boolean;
  readonly hostId: string;
  readonly state: ProviderCliState;
  readonly onClose: () => void;
}

export function KiroProfileSignIn(
  props: KiroSignInProps & { readonly profileId?: string },
): ReactNode {
  const hostName = useKiroComputerName(props.hostId);
  const admitStart = useKiroProfileAdmission(props.hostId);
  return (
    <LocalProviderSignInDialog
      {...props}
      hostName={hostName}
      mode="terminal"
      canRetry={props.canStart}
      admitScopedStart={admitStart}
      beforeWrite={null}
    />
  );
}

export function KiroProfileDialog(
  props: KiroSignInProps & {
    readonly onCreated: (profileId: string) => void;
  },
): ReactNode {
  const hostName = useKiroComputerName(props.hostId);
  const [label, setLabel] = useState("");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [key, setKey] = useState("");
  const id = useId();
  const submitting = useRef(false);
  const client = useHostClientForHostId(props.hostId);
  const admitDispatch = useKiroProfileAdmission(props.hostId);
  const create = useHostScopedMutationForClient(client, {
    method: "providers.createKiroProfile",
    admitDispatch,
    mutationKey: providersMutationKeys.createKiroProfile(),
    errorMessage: "Couldn't add the Kiro account.",
    errorToastDetail: true,
    invalidateMethods: ["providers.list"],
  });
  const submitted = useSubmittedSecretInput<string>(
    "Kiro key input is unavailable.",
  );
  const save = useSetProviderProfileApiKey(
    submitted.read,
    submitted.clear,
    undefined,
  );
  const error = create.error ?? save.error;
  const busy = !props.canStart || create.isPending || save.isPending;
  if (profileId !== null && terminal)
    return <KiroProfileSignIn {...props} profileId={profileId} />;
  const add = (): void => {
    if (busy || submitting.current || !label.trim()) return;
    submitting.current = true;
    create.mutate(
      { label: label.trim() },
      {
        onSuccess: (result) => {
          setProfileId(result.profileId);
          props.onCreated(result.profileId);
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };
  const addKey = (): void => {
    if (busy || submitting.current || profileId === null || !key.trim()) return;
    submitting.current = true;
    submitted.set(key.trim());
    setKey("");
    save.mutate(
      { providerId: "kiro", profileId },
      {
        // Per-call callbacks detach when this dialog closes. Invalidation stays on the mutation.
        onSuccess: props.onClose,
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {profileId === null
              ? "Add a Kiro account"
              : "Sign in to " + label.trim()}
          </DialogTitle>
          <DialogDescription>
            {profileId === null
              ? `This account stays on ${hostName}. You can choose it for each chat.`
              : `Sign in through a terminal or save an API key on ${hostName}.`}
          </DialogDescription>
        </DialogHeader>
        {profileId === null ? (
          <>
            <label htmlFor={id}>Account name</label>
            <Input
              id={id}
              value={label}
              maxLength={64}
              onChange={(event) => setLabel(event.target.value)}
              disabled={busy}
              onKeyDown={(e) => {
                if (e.key === "Enter") add();
              }}
            />
            <DialogFooter>
              <Button
                onClick={add}
                aria-busy={create.isPending}
                disabled={busy || !label.trim()}
              >
                {create.isPending ? <MutedAgentSpinner /> : null}
                Add account
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <Button
              onClick={() => {
                setKey("");
                setTerminal(true);
              }}
              disabled={busy}
            >
              Sign in with a device code
            </Button>
            <label htmlFor={id}>API key</label>
            <Input
              id={id}
              key="key"
              type="password"
              value={key}
              autoComplete="off"
              onChange={(event) => setKey(event.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addKey();
              }}
              disabled={busy}
            />
            <DialogFooter>
              <Button
                onClick={addKey}
                aria-busy={save.isPending}
                disabled={busy || !key.trim()}
              >
                {save.isPending ? <MutedAgentSpinner /> : null}
                Save key
              </Button>
            </DialogFooter>
          </>
        )}
        {error ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {error.message}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

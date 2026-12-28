import { useId, useRef, useState, type ReactNode } from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { providersMutationKeys } from "@/lib/query-keys";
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

interface KiroSignInProps {
  readonly hostId: string;
  readonly state: ProviderCliState;
  readonly onClose: () => void;
}

export function KiroProfileSignIn(
  props: KiroSignInProps & { readonly profileId: string },
): ReactNode {
  return (
    <LocalProviderSignInDialog
      {...props}
      hostName="this computer"
      mode="terminal"
      canRetry
      admitScopedStart={null}
      beforeWrite={null}
    />
  );
}

export function KiroProfileDialog(
  props: KiroSignInProps & {
    readonly onCreated: (profileId: string) => void;
  },
): ReactNode {
  const [label, setLabel] = useState("");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [key, setKey] = useState("");
  const id = useId();
  const submitting = useRef(false);
  const client = useHostClientForHostId(props.hostId);
  const create = useHostScopedMutationForClient(client, {
    method: "providers.createKiroProfile",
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
    props.onClose,
  );
  const busy = create.isPending || save.isPending;
  if (profileId !== null && terminal)
    return <KiroProfileSignIn {...props} profileId={profileId} />;
  const add = (): void => {
    if (submitting.current || !label.trim()) return;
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
    if (submitting.current || profileId === null || !key.trim()) return;
    submitting.current = true;
    submitted.set(key.trim());
    setKey("");
    save.mutate(
      { providerId: "kiro", profileId },
      {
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
              ? "This account stays on this computer. You can choose it for each chat."
              : "Sign in through a terminal or save an API key for this account."}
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
              <Button onClick={add} disabled={busy || !label.trim()}>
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
              <Button onClick={addKey} disabled={busy || !key.trim()}>
                Save key
              </Button>
            </DialogFooter>
          </>
        )}
        {create.error || save.error ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {create.error?.message ?? save.error?.message}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

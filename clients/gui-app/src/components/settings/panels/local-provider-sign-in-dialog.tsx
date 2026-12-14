import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  ProviderLoginRefusalMessage,
  ProviderLoginRefusalAction,
} from "@/components/providers/provider-login-refusal";
import {
  providerCanStartProfileOauth,
  providerHostBlock,
  providerSupportsTerminalLogin,
} from "@/components/providers/provider-signin-availability";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useLandingProviderStartTerminalLogin } from "@/hooks/providers/use-landing-provider-terminal-login";
import { useProvidersAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersCancelLoginForClient } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersLoginOwnershipForClient } from "@/hooks/providers/use-providers-login-ownership";
import { useProvidersStartLoginForClient } from "@/hooks/providers/use-providers-start-login-mutation";
import { useProvidersSubmitLoginCodeForClient } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLoginForClient } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { useOpenLink } from "@/lib/links/open-link";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { providerDisplayName } from "@/lib/provider-ordering";
import { providerTerminalGuidance } from "@/lib/providers/provider-setup-guidance";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { AddProfileWaitingStep } from "./add-provider-profile-dialog";
import {
  providerProfileLoginProgress,
  useProviderProfileLoginFlow,
} from "./use-provider-profile-login-flow";

interface LocalProviderSignInDialogProps {
  readonly state: ProviderCliState;
  readonly hostId: string;
  readonly hostName: string;
  readonly beforeWrite: (() => Promise<void>) | null;
  readonly onClose: () => void;
}

export function LocalProviderSignInDialog(
  props: LocalProviderSignInDialogProps,
): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sign in on {props.hostName}</DialogTitle>
          <DialogDescription>
            {providerDisplayName(props.state.providerId)}
          </DialogDescription>
        </DialogHeader>
        {providerSupportsTerminalLogin(props.state.loginCapability) ? (
          <LocalProviderTerminalLogin {...props} />
        ) : (
          <LocalProviderBrowserLogin {...props} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function LocalProviderBrowserLogin(
  props: LocalProviderSignInDialogProps,
): ReactNode {
  const { hostId, state, beforeWrite, onClose } = props;
  const client = useHostClientForHostId(hostId);
  const isLocalHost = client?.getActiveHost()?.kind !== "remote";
  const openLink = useOpenLink();
  const startLogin = useProvidersStartLoginForClient(client);
  const awaitLogin = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
  });
  const cancelLogin = useProvidersCancelLoginForClient(client);
  const input = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCodeForClient(
    client,
    input.read,
    input.clear,
  );
  const touchLogin = useProvidersTouchLoginForClient(client);
  const ensurePack = useProvidersEnsurePackForClient(client);
  const supportsLoginOwnership = useProvidersLoginOwnershipForClient(client);
  const flow = useProviderProfileLoginFlow({
    hostBlock: providerHostBlock(state, "sign-in"),
    supportsLoginOwnership,
    startLoginHostId: hostId,
    mode: "reauth",
    providerId: state.providerId,
    existingProfileId: null,
    onAmbientAuthenticated: onClose,
    loginCapability: state.loginCapability,
    startLogin: {
      ...startLogin,
      mutateAsync: async (request) => {
        await beforeWrite?.();
        return startLogin.mutateAsync(request);
      },
    },
    awaitLogin,
    cancelLogin,
    submitLoginCode,
    setSubmittedLoginCode: input.set,
    touchLogin,
    ensurePack: {
      ...ensurePack,
      mutateAsync: async (request) => {
        await beforeWrite?.();
        return ensurePack.mutateAsync(request);
      },
    },
    failureMessages: {
      notStarted: "Sign-in did not start.",
      notFinished: "Sign-in did not finish.",
    },
    onFailed: () => {},
  });
  const canStart =
    client !== null && providerCanStartProfileOauth(state, isLocalHost);
  const start = (): void =>
    flow.start({ label: null, shareSkillsAndPlugins: false });
  const startOnMount = useEffectEvent(() => {
    if (canStart) start();
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startOnMount();
  }, []);

  if (!canStart)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Sign-in is unavailable on {props.hostName}.
      </p>
    );
  if (flow.state.kind === "waiting" || flow.state.kind === "starting") {
    return (
      <AddProfileWaitingStep
        {...providerProfileLoginProgress(flow.state)}
        loginCapability={state.loginCapability}
        isLocalHost={isLocalHost}
        queuePending={flow.startPending}
        startingCopy={flow.startingCopy}
        cancelPending={flow.cancelPending}
        cancelDisabled={flow.commitPending}
        codePaste={flow.codePaste}
        onOpenExternalLink={(url) => {
          void openLink(url, "auth", null);
        }}
        onCancel={() => {
          flow.cancel();
          onClose();
        }}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {flow.state.kind === "failed" ? (
        <p role="alert" className="w-full text-ui-sm text-destructive">
          {flow.state.refusal === null ? (
            flow.state.message
          ) : (
            <ProviderLoginRefusalMessage
              providerId={state.providerId}
              refusal={flow.state.refusal}
            />
          )}
        </p>
      ) : null}
      {flow.state.kind === "failed" ? (
        <ProviderLoginRefusalAction refusal={flow.state.refusal} />
      ) : null}
      <Button type="button" variant="outline" size="sm" onClick={start}>
        Try again
      </Button>
    </div>
  );
}

function LocalProviderTerminalLogin(
  props: LocalProviderSignInDialogProps,
): ReactNode {
  const { hostId, state, beforeWrite, onClose } = props;
  const navigate = useNavigate();
  const version = useHostMethodSchemaVersion(
    hostId,
    "providers.startTerminalLogin",
  );
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const login = useLandingProviderStartTerminalLogin({
    providerId: state.providerId,
    hostId,
    launchedFromSessionId: null,
    onOpened: (draftId) => {
      const drafts = useLandingDraftStore.getState();
      try {
        drafts.installLandingDraft({
          id: draftId,
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: Date.now(),
          settings: useComposerRunSettingsStore
            .getState()
            .getGlobalRunSettings(hostId),
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          closed: false,
          returnedSandbox: null,
          namedHostId: hostId,
          durability: "in-memory",
        });
      } catch {
        // The installed draft remains available in memory if storage fails.
      }
      onClose();
      openLandingDraft(navigate, draftId);
    },
  });
  const start = useEffectEvent((current: () => boolean) => {
    void Promise.resolve()
      .then(() => beforeWrite?.())
      .then(
        () => {
          if (current()) login.start(allocateLandingDraftId());
        },
        (failure: unknown) => {
          if (current())
            setError(
              failure instanceof Error
                ? failure.message
                : "Couldn’t verify this computer’s environment.",
            );
        },
      );
  });
  const supported = version !== null && version.major >= 2;
  useEffect(() => {
    if (!supported) return;
    let current = true;
    start(() => current);
    return () => {
      current = false;
    };
  }, [attempt, supported]);

  if (!supported)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {providerTerminalGuidance(state.providerId).terminalHint}
      </p>
    );
  const failure = error ?? login.error?.message;
  return failure === undefined || failure === null ? (
    <p className="flex items-center gap-2 text-ui-sm text-muted-foreground">
      <MutedAgentSpinner /> Opening sign-in terminal
    </p>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-ui-sm text-destructive">
        {failure}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setError(null);
          login.reset();
          setAttempt(attempt + 1);
        }}
      >
        Try again
      </Button>
    </div>
  );
}

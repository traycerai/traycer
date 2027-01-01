import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { desktopSavedTabsPending } from "@/stores/tabs/desktop-landing-admission";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { providerLoginTimedOut } from "@traycer-clients/shared/providers/provider-login-timeout";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  ProviderLoginRefusalMessage,
  ProviderLoginRefusalAction,
} from "@/components/providers/provider-login-refusal";
import { providerHostBlock } from "@/components/providers/provider-signin-availability";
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
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";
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
import type { LocalProviderSignInMode } from "./use-local-provider-sign-in-mode";

interface LocalProviderSignInDialogProps {
  readonly profileId?: string;
  readonly state: ProviderCliState;
  readonly hostId: string;
  readonly hostName: string;
  readonly mode: LocalProviderSignInMode;
  readonly canRetry: boolean;
  readonly admitScopedStart: (() => Promise<HostDispatchAdmission>) | null;
  readonly beforeWrite:
    | ((
        requireSignIn: boolean,
        checkingLifetime: AbortSignal | undefined,
      ) => Promise<HostDispatchAdmission>)
    | null;
  readonly onClose: () => void;
}

function terminalDialogClosed(): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "Sign-in dialog closed",
    method: "providers.startTerminalLogin",
    requestId: "",
    mayHaveDispatched: false,
  });
}

export function LocalProviderSignInDialog(
  props: LocalProviderSignInDialogProps,
): ReactNode {
  const terminalLifetimeRef = useRef<AbortController | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        terminalLifetimeRef.current?.abort(terminalDialogClosed());
        props.onClose();
      }}
    >
      {/* A concealed pane removes the portal while the attempt stays open. */}
      {props.mode === "terminal" ? (
        <LocalProviderTerminalLogin
          {...props}
          lifetimeRef={terminalLifetimeRef}
        />
      ) : (
        <LocalProviderBrowserLogin {...props} />
      )}
    </Dialog>
  );
}

function LocalProviderSignInContent(props: {
  readonly hostName: string;
  readonly providerId: ProviderCliState["providerId"];
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          Sign in on {props.hostName}
        </DialogTitle>
        <DialogDescription>
          {providerDisplayName(props.providerId)}
        </DialogDescription>
      </DialogHeader>
      {props.children}
    </DialogContent>
  );
}

function LocalProviderBrowserLogin(
  props: LocalProviderSignInDialogProps,
): ReactNode {
  const { hostId, state, admitScopedStart, beforeWrite, onClose } = props;
  const client = useHostClientForHostId(hostId);
  const isLocalHost = client?.getActiveHost()?.kind !== "remote";
  const openLink = useOpenLink();
  const admitDispatch =
    beforeWrite === null ? undefined : () => beforeWrite(false, undefined);
  const startAdmittedRef = useRef(false);
  const signedInRef = useRef(false);
  const startLogin = useProvidersStartLoginForClient(
    client,
    beforeWrite === null
      ? (admitScopedStart ?? undefined)
      : async () => {
          // Repeated start calls can attach while the CLI's login probe is unchecked.
          const admission = await beforeWrite(
            !startAdmittedRef.current,
            undefined,
          );
          startAdmittedRef.current = true;
          return admission;
        },
  );
  const awaitLogin = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
    admitDispatch,
  });
  const cancelLogin = useProvidersCancelLoginForClient(client);
  const input = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCodeForClient(
    client,
    input.read,
    input.clear,
    admitDispatch,
  );
  const touchLogin = useProvidersTouchLoginForClient(client, admitDispatch);
  const ensurePack = useProvidersEnsurePackForClient(client, admitDispatch);
  const supportsLoginOwnership = useProvidersLoginOwnershipForClient(client);
  const flow = useProviderProfileLoginFlow({
    hostBlock: providerHostBlock(state, "sign-in"),
    supportsLoginOwnership,
    startLoginHostId: hostId,
    mode: "reauth",
    providerId: state.providerId,
    existingProfileId: null,
    onAmbientAuthenticated: () => {
      signedInRef.current = true;
      onClose();
    },
    loginCapability: state.loginCapability,
    startLogin,
    awaitLogin,
    cancelLogin,
    submitLoginCode,
    setSubmittedLoginCode: input.set,
    touchLogin,
    ensurePack,
    failureMessages: {
      notStarted: "Sign-in did not start.",
      notFinished: "Sign-in did not finish.",
    },
    onFailed: () => {},
  });
  const start = (): void => {
    startAdmittedRef.current = false;
    flow.start({ label: null, shareSkillsAndPlugins: false });
  };
  const startOnMount = useEffectEvent(start);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startOnMount();
  }, []);
  // Only the last holder to leave ends a shared sign-in.
  // One that worked closes the dialog while its state still reads `waiting`.
  const releaseWhenGone = useEffectEvent(() => {
    if (!signedInRef.current) flow.releaseOnClose();
  });
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // StrictMode's setup runs again before the microtask.
      queueMicrotask(() => {
        if (!mountedRef.current) releaseWhenGone();
      });
    };
  }, []);

  const body =
    flow.state.kind === "waiting" || flow.state.kind === "starting" ? (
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
    ) : (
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!props.canRetry}
          onClick={start}
        >
          {flow.state.kind === "failed" &&
          providerLoginTimedOut(flow.state.refusal)
            ? "Sign in"
            : "Try again"}
        </Button>
      </div>
    );
  return (
    <LocalProviderSignInContent
      hostName={props.hostName}
      providerId={state.providerId}
    >
      {body}
    </LocalProviderSignInContent>
  );
}

function LocalProviderTerminalLogin(
  props: LocalProviderSignInDialogProps & {
    readonly lifetimeRef: RefObject<AbortController | null>;
  },
): ReactNode {
  const { hostId, state, admitScopedStart, beforeWrite, onClose, lifetimeRef } =
    props;
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [allocationFailed, setAllocationFailed] = useState(false);
  const login = useLandingProviderStartTerminalLogin({
    ...(props.profileId === undefined ? {} : { profileId: props.profileId }),
    providerId: state.providerId,
    hostId,
    launchedFromSessionId: null,
    admitDispatch: async () => {
      const checkingLifetime = lifetimeRef.current?.signal;
      if (checkingLifetime === undefined || checkingLifetime.aborted)
        throw terminalDialogClosed();
      const admission = await (beforeWrite?.(true, checkingLifetime) ??
        admitScopedStart?.());
      const signal =
        admission === undefined
          ? new AbortController().signal
          : anyAbortSignal([admission.signal]);
      // A dismissed dialog prevents the send. If the frame already went out,
      // keep its response so the returned session can be closed.
      return {
        signal: guardHostDispatch(
          signal,
          () =>
            !checkingLifetime.aborted &&
            hostDispatchIsCurrent(admission?.signal ?? null),
        ),
        release: () => admission?.release(),
      };
    },
    onOpened: (draftId) => {
      if (lifetimeRef.current?.signal.aborted !== false) return false;
      if (desktopSavedTabsPending()) {
        setAllocationFailed(true);
        return false;
      }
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
  const start = useEffectEvent(() => {
    let draftId: string;
    try {
      draftId = allocateLandingDraftId();
    } catch {
      setAllocationFailed(true);
      return;
    }
    login.start(draftId);
  });
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetimeRef.current = controller;
    // Let a replayed mount dispose of its controller before starting an RPC.
    const launch = () => {
      if (!controller.signal.aborted) start();
    };
    queueMicrotask(() => {
      if (!controller.signal.aborted && !deferDraftUntilBound(launch)) launch();
    });
    return () => controller.abort(terminalDialogClosed());
  }, [attempt, lifetimeRef]);
  const failure = allocationFailed
    ? "Couldn't open a sign-in terminal."
    : login.error?.message;
  const body =
    failure === undefined ? (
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
          disabled={!props.canRetry}
          onClick={() => {
            login.reset();
            setAllocationFailed(false);
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  return (
    <LocalProviderSignInContent
      hostName={props.hostName}
      providerId={state.providerId}
    >
      {body}
    </LocalProviderSignInContent>
  );
}

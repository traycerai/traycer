import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { useProvidersLoginOwnershipForClient } from "@/hooks/providers/use-providers-login-ownership";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  ExternalLink,
  LogIn,
} from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  PROVIDER_DISPLAY_NAMES,
  type AntigravityLoginMethod,
  type ProviderCliState,
  type ProviderId,
  type ProviderLoginRefusal,
  type ProviderLoginTarget,
  type ProviderProfile,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import { nextProfileAccentColor } from "@traycer/protocol/host/provider-profile-accent-color";
import type { HostRpcRegistry } from "@/lib/host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { ProviderProfileCard } from "@/components/providers/provider-profile-card";
import { AccentDot } from "@/components/providers/accent-dot";
import {
  ADD_PROFILE_DIALOG_TITLE,
  alreadySignedInAsText,
  SIGN_IN_TEXT,
  SIGN_IN_WITH_ANOTHER_TEXT,
  signedInAsText,
  USE_PROFILE_TEXT,
} from "@/components/providers/profile-sync-copy";
import {
  useCachedProviderProfilesReader,
  useCachedProvidersListSource,
  type CachedProviderProfilesReader,
} from "@/hooks/providers/use-cached-providers-list";
import {
  listOffersSignIns,
  profileDisplayLabel,
  profileUsesRecord,
} from "@/components/providers/provider-profile-model";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useProvidersStartLoginForClient } from "@/hooks/providers/use-providers-start-login-mutation";
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";
import { useProvidersDestinationAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersCancelLoginForClient } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersSubmitLoginCodeForClient } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLoginForClient } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useAccountProfileRecolorForClient } from "@/hooks/providers/use-account-profile-recolor";
import { useNameProfileRecordForClient } from "@/hooks/providers/use-name-profile-record-mutation";
import { useRenameProviderProfileForClient } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { useOpenLink } from "@/lib/links/open-link";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import type { ProviderLoginStartCopy } from "@/components/providers/provider-login-start";
import {
  ProviderLoginRefusalAction,
  ProviderLoginRefusalMessage,
} from "@/components/providers/provider-login-refusal";
import {
  providerHostBlock,
  providerHostBlockLabel,
  type ProviderHostBlock,
} from "@/components/providers/provider-signin-availability";
import { providerLoginRetryLabel } from "@/lib/providers/provider-login-retry-label";
import { resolveProfileAccentColor } from "@/lib/providers/profile-accent-color";
import { CodePasteField, CodePasteRestartNotice } from "./code-paste-field";
import { SignInCopyIconButton } from "./sign-in-copy-icon-button";
import {
  openBrowserLabel,
  useAutoOpenLoginUrl,
} from "./use-auto-open-login-url";
import { waitingStepCopy } from "./waiting-step-copy";
import {
  useProviderDestinationLoginFlow,
  providerProfileLoginProgress,
  resultWithoutRow,
  type ProviderProfileLoginFlowCodePaste,
  type ProviderProfileLoginFlowState,
  type ProviderTargetLoginResult,
} from "./use-provider-profile-login-flow";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { AntigravitySignInMethodStepSection } from "./antigravity-sign-in-method-chooser";
import {
  antigravityMethodForStartRequest,
  supportsAntigravitySignInMethodChooser,
} from "./antigravity-sign-in-method-model";

/**
 * Whether a new managed profile for this provider can SHARE the ambient
 * `skills/` and `plugins/` directories instead of copying them - i.e. whether
 * the "Share skills and plugins" checkbox does anything.
 *
 * The real driver is host-side: `seedManagedProfileDir` honours
 * `shareSkillsAndPlugins` only on the `partial-overlay` layout branch
 * (`profile-seeding.ts`), which today is claude-code alone. Codex also has
 * profiles and is also excluded, and that exclusion is CORRECT rather than an
 * oversight: codex takes the `overlay` branch, whose seeding never reads the
 * flag, so offering the checkbox there would send a request the host silently
 * discards.
 *
 * Exhaustive rather than the `providerId === "claude-code"` test it replaces.
 * The old check would have kept quietly answering "no" for a future provider on
 * the partial-overlay layout - a checkbox that should render and doesn't is
 * invisible, so nothing would ever have reported it. This is still a second
 * registration point for a host-side fact; a capability flag on the wire would
 * be the deeper fix, and is deliberately not being minted for a single-member
 * set on a released schema.
 */
const PROVIDER_SHARES_SKILLS_AND_PLUGINS: Record<
  ProviderCliState["providerId"],
  boolean
> = {
  "claude-code": true,
  codex: false,
  opencode: false,
  cursor: false,
  traycer: false,
  openrouter: false,
  huggingface: false,
  grok: false,
  qwen: false,
  kiro: false,
  droid: false,
  kimi: false,
  copilot: false,
  kilocode: false,
  amp: false,
  devin: false,
  pi: false,
  hermes: false,
  omp: false,
  reasonix: false,
  antigravity: false,
  commandcode: false,
};

export interface FailedProviderProfileAttempt {
  readonly providerId: ProviderCliState["providerId"];
  readonly message: string;
  /** The message is the host's own sentence, not the flow's generic line. */
  readonly hostSentence: boolean;
}

export interface ProviderTargetLoginControls {
  readonly onSignInWithAnother: () => void;
  /** Null until the person picks one: the environment then chose the color. */
  readonly pickedColor: ProviderProfileAccentColor | null;
}

/** Whether "Sign in" is held off: any one reason is enough. */
function linkHeldOff(reasons: {
  readonly checking: boolean;
  readonly labelEmpty: boolean;
  readonly busy: boolean;
  readonly macosBlocked: boolean;
}): boolean {
  return (
    reasons.checking ||
    reasons.labelEmpty ||
    reasons.busy ||
    reasons.macosBlocked
  );
}

interface AddProviderProfileDialogProps {
  readonly admitDispatch?: (() => Promise<HostDispatchAdmission>) | undefined;
  readonly namedHostId?: string;
  readonly validatedOutcomes?:
    | {
        readonly offersSignIns: boolean;
        readonly reader: CachedProviderProfilesReader;
      }
    | undefined;
  readonly target: ProviderLoginTarget | null;
  readonly targetResult:
    | ((
        result: ProviderTargetLoginResult,
        controls: ProviderTargetLoginControls,
      ) => ReactNode)
    | null;
  readonly state: ProviderCliState;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly isLocalHost: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** `null` retracts a previously reported failure: fired when a new attempt
   *  starts and when an attempt completes, so a stale "sign-in did not
   *  finish" banner never sits next to a profile that DID sign in. */
  readonly onFailedAttempt: (
    attempt: FailedProviderProfileAttempt | null,
  ) => void;
  readonly onProfileCreated: (profileId: string) => void;
}

export function AddProviderProfileDialog(
  props: AddProviderProfileDialogProps,
): ReactNode {
  return (
    <ProviderProfileSignInDialog
      {...props}
      providerId={props.state.providerId}
      profiles={props.state.profiles}
      blocked={null}
      switchSourceProfileId={null}
    />
  );
}

/**
 * Add a profile, opened before it is known whether the sign-in can start. The
 * one dialog stays open throughout: the form shows at once, and Sign in waits
 * while `state` is null.
 */
export function PendingAddProviderProfileDialog(
  props: Omit<AddProviderProfileDialogProps, "state"> & {
    readonly providerId: ProviderId;
    readonly profiles: readonly ProviderProfile[];
    readonly state: ProviderCliState | null;
    /** Why this sign-in cannot go on, shown in place of Sign in. */
    readonly blocked: ReactNode | null;
  },
): ReactNode {
  return (
    <ProviderProfileSignInDialog {...props} switchSourceProfileId={null} />
  );
}

export function SwitchAccountSignInDialog(
  props: AddProviderProfileDialogProps & {
    readonly switchSourceProfileId: string;
  },
): ReactNode {
  return (
    <ProviderProfileSignInDialog
      {...props}
      providerId={props.state.providerId}
      profiles={props.state.profiles}
      blocked={null}
    />
  );
}

function ProviderProfileSignInDialog({
  admitDispatch,
  namedHostId,
  validatedOutcomes,
  providerId,
  profiles,
  state,
  blocked,
  client,
  isLocalHost,
  open,
  onOpenChange,
  onFailedAttempt,
  onProfileCreated,
  target,
  targetResult,
  switchSourceProfileId,
}: Omit<AddProviderProfileDialogProps, "state"> & {
  readonly providerId: ProviderId;
  readonly profiles: readonly ProviderProfile[];
  readonly state: ProviderCliState | null;
  readonly blocked: ReactNode | null;
  readonly switchSourceProfileId: string | null;
}): ReactNode {
  const openLink = useOpenLink();
  const getSignInHostId = (): string | null =>
    namedHostId ?? client?.getActiveHostId() ?? null;
  const signInHostId = getSignInHostId();
  const redialSignInHost = (): void => {
    if (signInHostId !== null) redialHostForRetry(signInHostId);
  };
  const supportsShareSkillsAndPlugins =
    PROVIDER_SHARES_SKILLS_AND_PLUGINS[providerId];
  const [shareSkillsAndPlugins, setShareSkillsAndPlugins] = useState(
    supportsShareSkillsAndPlugins,
  );
  const [label, setLabel] = useState("New profile");
  const { checking, loginCapability, antigravityCli, hostBlock } =
    signInComputer(state);
  const [antigravityMethod, setAntigravityMethod] =
    useState<AntigravityLoginMethod>("oauth-personal");
  const loginVersion = readHostMethodSchemaVersion(
    signInHostId,
    "providers.startLogin",
  );
  const antigravityChooserSupported = supportsAntigravitySignInMethodChooser({
    providerId,
    antigravityCli,
    loginVersion,
    isManagedProfile: true,
    loginTarget: target,
  });
  const { offersSignIns, profileOutcomes } = useAddProfileOutcomes({
    client,
    providerId,
    target,
    open,
    validatedOutcomes,
  });
  // The row this sign-in creates joins `profiles` with the dialog's own
  // colour, so only what was here at open is beside it.
  const [profileIdsAtOpen] = useState(
    () =>
      new Set(
        profilesBesideNewOne(profiles, offersSignIns).map(
          (profile) => profile.profileId,
        ),
      ),
  );
  const otherProfiles = profiles.filter((profile) =>
    profileIdsAtOpen.has(profile.profileId),
  );
  const [freeColor] = useState(() =>
    nextProfileAccentColor(
      otherProfiles.map((profile) =>
        resolveProfileAccentColor(profile.profileId, profile.accentColor),
      ),
    ),
  );
  const [pickedColor, setPickedColor] =
    useState<ProviderProfileAccentColor | null>(null);
  const accentColor = pickedColor ?? freeColor;
  const [emailRevealed, setEmailRevealed] = useState(false);
  const finalizeAttemptRef = useRef<string | null>(null);
  const completedHandledRef = useRef(false);
  // Keep the committed name through recolor completion and retry, which still
  // receive the profile snapshot from before naming.
  const [namingCommittedProfile, setNamingCommittedProfile] =
    useState<ProviderProfile | null>(null);
  const startLogin = useProvidersStartLoginForClient(client, admitDispatch);
  const awaitLogin = useProvidersDestinationAwaitLoginForClient(
    {
      client,
      getCacheHostId: getSignInHostId,
      admitDispatch,
    },
    target !== null,
  );
  const cancelLogin = useProvidersCancelLoginForClient(client);
  const submittedLoginCode = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCodeForClient(
    client,
    submittedLoginCode.read,
    submittedLoginCode.clear,
    admitDispatch,
  );
  const touchLogin = useProvidersTouchLoginForClient(client, admitDispatch);
  const ensurePack = useProvidersEnsurePackForClient(client, admitDispatch);
  const supportsLoginOwnership = useProvidersLoginOwnershipForClient(client);
  const macosBlock = hostBlock?.kind === "macos" ? hostBlock : null;
  const flow = useProviderDestinationLoginFlow(
    {
      hostBlock,
      supportsLoginOwnership,
      startLoginHostId: signInHostId,
      mode: "create",
      providerId,
      existingProfileId: null,
      loginCapability,
      computerUnanswered: checking,
      startLogin,
      awaitLogin,
      cancelLogin,
      submitLoginCode,
      setSubmittedLoginCode: submittedLoginCode.set,
      touchLogin,
      ensurePack,
      failureMessages: {
        notStarted:
          "Sign-in did not start. You can retry when the provider is available.",
        notFinished: "Sign-in did not finish. Retry when you are ready.",
      },
      onFailed: (message, hostSentence) =>
        onFailedAttempt({
          providerId,
          message,
          hostSentence,
        }),
    },
    profileOutcomes,
    target,
    client,
  );
  const { mutation: renameProfile, recordFailure: namingRecordFailure } =
    useAddProfileRename(client, providerId, flow.state, offersSignIns);
  const recolorProfile = useAddProfileRecolor(client, providerId, flow.state);
  const targetTerminal = destinationResult(flow.state, blocked);
  const trimmedLabel = label.trim();
  const linking = flow.state.kind !== "start";
  const { finalizing, dismissalLocked } = resolveDialogLockState({
    flowState: flow.state,
    commitPending: flow.commitPending,
    recolorPending: recolorProfile.isPending,
    recolorError: recolorProfile.error,
    renamePending: renameProfile.isPending,
    renameError: renameProfile.error,
  });

  // Post-auth naming step: a freshly created (non-duplicate) profile whose
  // resolved email matches another active profile of the same provider -
  // the split-by-organization case now possible now that same-email,
  // different-org sign-ins mint distinct profiles instead of deduping. Holds
  // the dialog open on the resolved identity so the user can tell the two
  // apart before the default label sticks. Once naming is committed, a later
  // recolor retry never re-shows it.
  const naming = resolveNamingStep(
    flow.state,
    namingCommittedProfile?.profileId ?? null,
  );

  const complete = (profile: ProviderProfile): void => {
    onFailedAttempt(null);
    onProfileCreated(profile.profileId);
    onOpenChange(false);
  };

  const finalizeProfile = (profile: ProviderProfile): void => {
    // The environment gave the profile a free color as it saved it, knowing the
    // profiles added since this dialog opened. Only a picked one replaces it.
    const color = profileUsesRecord(profile) ? pickedColor : accentColor;
    if (color === null || color === profile.accentColor) {
      complete(profile);
      return;
    }
    recolorProfile.mutate(
      {
        providerId,
        profileId: profile.profileId,
        accentColor: color,
        enabled: profile.enabled,
        environmentProfileId: profile.environmentProfileId ?? null,
      },
      { onSuccess: () => complete(profile) },
    );
  };

  const commitNaming = (profile: ProviderProfile): void => {
    if (trimmedLabel.length === 0) return;
    if (trimmedLabel === profile.label) {
      setNamingCommittedProfile(profile);
      // Claim the attempt before finalizing directly - otherwise the render
      // this triggers flips `naming` to null, and the effect below (which
      // has no dependency array) sees an unclaimed `finalizeAttemptRef` and
      // calls `finalizeProfile` a second time.
      finalizeAttemptRef.current = profile.profileId;
      finalizeProfile(profile);
      return;
    }
    renameProfile.mutate(
      {
        providerId,
        profileId: profile.profileId,
        label: trimmedLabel,
        enabled: profile.enabled,
        environmentProfileId: profile.environmentProfileId ?? null,
      },
      {
        onSuccess: (result) => {
          const renamedProfile = {
            ...profile,
            label: typeof result === "string" ? result : trimmedLabel,
          };
          setNamingCommittedProfile(renamedProfile);
          finalizeAttemptRef.current = profile.profileId;
          finalizeProfile(renamedProfile);
        },
      },
    );
  };

  useEffect(() => {
    if (flow.state.kind === "cancelled") {
      onOpenChange(false);
      return;
    }
    if (flow.state.kind === "completed") {
      if (completedHandledRef.current) return;
      completedHandledRef.current = true;
      onFailedAttempt(null);
      onProfileCreated(flow.state.profileId);
      onOpenChange(false);
      return;
    }
    completedHandledRef.current = false;
    if (flow.state.kind === "identity" && flow.state.restoredExisting) {
      if (finalizeAttemptRef.current === flow.state.profileId) return;
      finalizeAttemptRef.current = flow.state.profileId;
      toast.success(`Signed in to ${profileDisplayLabel(flow.state.profile)}`);
      complete(flow.state.profile);
      return;
    }
    if (
      flow.state.kind !== "identity" ||
      flow.state.existingProfileId !== null ||
      finalizeAttemptRef.current === flow.state.profileId ||
      naming !== null
    ) {
      return;
    }
    finalizeAttemptRef.current = flow.state.profileId;
    finalizeProfile(flow.state.profile);
  });

  const close = (nextOpen: boolean): void => {
    if (!nextOpen && dismissalLocked) return;
    if (!nextOpen && flow.state.kind === "starting") {
      flow.cancel();
      return;
    }
    if (!nextOpen && flow.state.kind === "waiting") {
      flow.cancel();
    }
    onOpenChange(nextOpen);
  };

  const linkAccount = (): void => {
    if (trimmedLabel.length === 0) return;
    // A fresh attempt supersedes any previously reported failure - covers
    // both the initial "Sign in" and the failed-state Retry.
    onFailedAttempt(null);
    flow.start({
      label: trimmedLabel,
      shareSkillsAndPlugins:
        supportsShareSkillsAndPlugins && shareSkillsAndPlugins,
      antigravityMethod: antigravityMethodForStartRequest({
        chooserSupported: antigravityChooserSupported,
        selectedMethod: antigravityMethod,
      }),
    });
  };

  const retryFinalize = (): void => {
    if (flow.state.kind !== "identity") return;
    const profile =
      namingCommittedProfile?.profileId === flow.state.profileId
        ? namingCommittedProfile
        : flow.state.profile;
    finalizeProfile(profile);
  };

  const duplicateProfile =
    flow.state.kind === "identity" && flow.state.existingProfileId !== null
      ? flow.state.profile
      : null;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,42rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,30rem)] flex-col overflow-hidden sm:max-w-none"
        showCloseButton={dialogShowsCloseButton(flow.state, blocked)}
        onEscapeKeyDown={(event) => {
          if (dismissalLocked) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (dismissalLocked) event.preventDefault();
        }}
        aria-describedby={undefined}
      >
        <AddProfileDialogHeader
          offersSignIns={offersSignIns}
          providerId={providerId}
        />

        {showsSetupForm(target, targetTerminal) ? (
          <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-5">
            <AddProfileSetupFields
              target={target}
              profiles={otherProfiles}
              label={label}
              onLabelChange={setLabel}
              accentColor={accentColor}
              onAccentColorChange={setPickedColor}
              linking={linking}
              blocked={blocked !== null}
              naming={naming !== null}
              finalizing={finalizing}
              supportsShareSkillsAndPlugins={supportsShareSkillsAndPlugins}
              shareSkillsAndPlugins={shareSkillsAndPlugins}
              onShareSkillsAndPluginsChange={setShareSkillsAndPlugins}
            />

            <ProfileMacosNotice
              block={macosBlock}
              providerId={providerId}
              visible={flow.state.kind === "start"}
            />
            <AntigravitySignInMethodStepSection
              supported={antigravityChooserSupported}
              flowKind={flow.state.kind}
              value={antigravityMethod}
              disabled={flow.busy}
              onChange={setAntigravityMethod}
            />
            <AddProfileSignInSlot
              blocked={blocked}
              settled={targetTerminal !== null}
            >
              <AddProfileAccountSection
                providerId={providerId}
                flowState={flow.state}
                loginCapability={loginCapability}
                isLocalHost={isLocalHost}
                offersSignIns={offersSignIns}
                startPending={flow.startPending}
                startingCopy={flow.startingCopy}
                cancelPending={flow.cancelPending}
                cancelDisabled={flow.commitPending}
                codePaste={flow.codePaste}
                finalizing={finalizing}
                finalizeError={recolorProfile.error}
                duplicateProfile={duplicateProfile}
                naming={naming}
                namingError={reportedSaveFailure(
                  renameProfile.error,
                  "Couldn't rename profile.",
                )}
                namingRecordFailure={namingRecordFailure}
                emailRevealed={emailRevealed}
                setEmailRevealed={setEmailRevealed}
                checking={checking}
                linkDisabled={linkHeldOff({
                  checking,
                  labelEmpty: trimmedLabel.length === 0,
                  busy: flow.busy,
                  macosBlocked: macosBlock !== null,
                })}
                onLink={linkAccount}
                onOpenExternalLink={(url) => {
                  void openLink(url, "auth", null);
                }}
                onCancel={() => close(false)}
                onRetryLogin={() => {
                  redialSignInHost();
                  linkAccount();
                }}
                onRetryFinalize={retryFinalize}
              />
            </AddProfileSignInSlot>
          </div>
        ) : null}
        {targetTerminal === null
          ? null
          : targetResult?.(targetTerminal, {
              onSignInWithAnother: linkAccount,
              pickedColor,
            })}
        <AddProfileUnstartedFooter
          blocked={blocked !== null}
          flowState={flow.state}
          onClose={() => close(false)}
        />
        {naming !== null ? (
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={trimmedLabel.length === 0 || finalizing}
              onClick={() => commitNaming(naming.profile)}
            >
              {finalizing ? <MutedAgentSpinner /> : null}
              Save profile
            </Button>
          </DialogFooter>
        ) : null}
        <AddProfileOutcomeFooter
          flowState={flow.state}
          sameAccountProfileId={switchSourceProfileId}
          offersSignIns={offersSignIns}
          showsSignedIn={naming === null && recolorProfile.error === null}
          finalizing={finalizing}
          onUse={complete}
          onSignInWithAnother={linkAccount}
          listRereadPending={flow.listRereadPending}
          onRetryListRead={() => {
            redialSignInHost();
            flow.retryListRead();
          }}
          onDone={() => {
            onFailedAttempt(null);
            onOpenChange(false);
          }}
        />
        {duplicateProfile !== null ? (
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={linkAccount}
            >
              Sign in again
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => close(false)}
            >
              Done
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether this dialog reads a completed sign-in's `profileOutcome`: only on a
 * computer that offers sign-ins by itself, by the list `state` came from (read
 * from the cache its caller keeps, never fetched here).
 */
function useAddProfileOutcomes(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly providerId: ProviderCliState["providerId"];
  readonly target: ProviderLoginTarget | null;
  readonly open: boolean;
  readonly validatedOutcomes: AddProviderProfileDialogProps["validatedOutcomes"];
}): {
  readonly offersSignIns: boolean;
  readonly profileOutcomes: CachedProviderProfilesReader | null;
} {
  const { client, providerId, target, open, validatedOutcomes } = input;
  const source =
    target === null && validatedOutcomes === undefined ? client : null;
  // Only the sign-in offer shapes this dialog. Profile changes already
  // reach its parent through the provider query.
  const { read, subscribe } = useCachedProvidersListSource(
    useRequesterHostId(source),
  );
  const liveOffersSignIns = useSyncExternalStore(subscribe, () =>
    listOffersSignIns(read().list),
  );
  const [offersSignInsAtOpen, setOffersSignInsAtOpen] = useState<
    boolean | null
  >(open ? liveOffersSignIns : null);
  if (open && offersSignInsAtOpen === null)
    setOffersSignInsAtOpen(liveOffersSignIns);
  if (!open && offersSignInsAtOpen !== null) setOffersSignInsAtOpen(null);
  const offersSignIns = offersSignInsAtOpen ?? liveOffersSignIns;
  const reader = useCachedProviderProfilesReader(source, providerId);
  if (validatedOutcomes !== undefined) {
    return {
      offersSignIns: validatedOutcomes.offersSignIns,
      profileOutcomes: validatedOutcomes.offersSignIns
        ? validatedOutcomes.reader
        : null,
    };
  }
  return {
    offersSignIns: target !== null || offersSignIns,
    profileOutcomes: target === null && offersSignIns ? reader : null,
  };
}

function addProfileDialogTitle(
  offersSignIns: boolean,
  providerId: ProviderCliState["providerId"],
): string {
  return offersSignIns
    ? ADD_PROFILE_DIALOG_TITLE
    : `Add new ${PROVIDER_DISPLAY_NAMES[providerId]} profile`;
}

function AddProfileDialogHeader({
  offersSignIns,
  providerId,
}: {
  readonly offersSignIns: boolean;
  readonly providerId: ProviderCliState["providerId"];
}): ReactNode {
  return (
    <DialogHeader className="gap-1.5">
      <DialogTitle>
        {addProfileDialogTitle(offersSignIns, providerId)}
      </DialogTitle>
    </DialogHeader>
  );
}

/**
 * Closing after the host has the sign-in never cancels: a cancel would retire
 * the answer the computer keeps for it.
 */
function dialogShowsCloseButton(
  flowState: ProviderProfileLoginFlowState,
  blocked: ReactNode | null,
): boolean {
  return (
    blocked !== null ||
    flowState.kind === "start" ||
    flowState.kind === "already-signed-in" ||
    flowState.kind === "list-unread" ||
    flowState.kind === "profile-pending" ||
    flowState.kind === "removed"
  );
}

function ProfileMacosNotice({
  block,
  providerId,
  visible,
}: {
  readonly block: Extract<ProviderHostBlock, { kind: "macos" }> | null;
  readonly providerId: ProviderCliState["providerId"];
  readonly visible: boolean;
}): ReactNode {
  if (block === null || !visible) return null;
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {providerHostBlockLabel(block, PROVIDER_DISPLAY_NAMES[providerId])}
    </p>
  );
}

function AddProfileAccountSection({
  providerId,
  flowState,
  loginCapability,
  isLocalHost,
  offersSignIns,
  startPending,
  startingCopy,
  cancelPending,
  cancelDisabled,
  codePaste,
  finalizing,
  finalizeError,
  duplicateProfile,
  naming,
  namingError,
  namingRecordFailure,
  emailRevealed,
  setEmailRevealed,
  checking,
  linkDisabled,
  onLink,
  onOpenExternalLink,
  onCancel,
  onRetryLogin,
  onRetryFinalize,
}: {
  readonly providerId: ProviderCliState["providerId"];
  readonly flowState: ProviderProfileLoginFlowState;
  readonly loginCapability: ProviderCliState["loginCapability"] | null;
  readonly isLocalHost: boolean;
  readonly offersSignIns: boolean;
  readonly startPending: boolean;
  readonly startingCopy: ProviderLoginStartCopy | null;
  readonly cancelPending: boolean;
  readonly cancelDisabled: boolean;
  readonly codePaste: ProviderProfileLoginFlowCodePaste;
  readonly finalizing: boolean;
  readonly finalizeError: Error | null;
  readonly duplicateProfile: ProviderProfile | null;
  readonly naming: NamingStepState | null;
  readonly namingError: Error | null;
  readonly namingRecordFailure: Error | null;
  readonly emailRevealed: boolean;
  readonly setEmailRevealed: (value: boolean) => void;
  readonly checking: boolean;
  readonly linkDisabled: boolean;
  readonly onLink: () => void;
  readonly onOpenExternalLink: (url: string) => void;
  readonly onCancel: () => void;
  readonly onRetryLogin: () => void;
  readonly onRetryFinalize: () => void;
}): ReactNode {
  const signInBody =
    offersSignIns || resultWithoutRow(flowState) !== null
      ? signInAccountBody({
          providerId,
          flowState,
          settingUp:
            duplicateProfile === null &&
            naming === null &&
            finalizeError === null,
        })
      : null;
  if (signInBody !== null) return signInBody;

  if (flowState.kind === "start") {
    return (
      <SignInCard
        disabled={linkDisabled}
        checking={checking}
        onSignIn={onLink}
      />
    );
  }

  if (flowState.kind === "starting" || flowState.kind === "waiting") {
    return (
      <div className="border-t border-border/60 pt-4">
        <AddProfileWaitingStep
          {...providerProfileLoginProgress(flowState)}
          loginCapability={loginCapability}
          isLocalHost={isLocalHost}
          queuePending={startPending}
          startingCopy={startingCopy}
          cancelPending={cancelPending}
          cancelDisabled={cancelDisabled}
          codePaste={codePaste}
          onOpenExternalLink={onOpenExternalLink}
          onCancel={onCancel}
        />
      </div>
    );
  }

  if (flowState.kind === "failed") {
    return (
      <AddProfileFailureStep
        providerId={providerId}
        message={flowState.message}
        refusal={flowState.refusal}
        onCancel={onCancel}
        onRetry={onRetryLogin}
      />
    );
  }

  if (flowState.kind === "cancelled") {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-foreground/3 p-3 text-ui-sm text-muted-foreground">
        <MutedAgentSpinner />
        <span>Cancelling sign-in</span>
      </div>
    );
  }

  if (duplicateProfile !== null) {
    return <DuplicateAccountNotice profile={duplicateProfile} />;
  }

  if (naming !== null) {
    return (
      <AddProfileNamingStep
        profile={naming.profile}
        collisionProfile={naming.collisionProfile}
        error={namingError}
        recordFailure={namingRecordFailure}
        emailRevealed={emailRevealed}
        setEmailRevealed={setEmailRevealed}
      />
    );
  }

  if (flowState.kind === "identity" && finalizeError !== null) {
    return (
      <AddProfileFailureStep
        providerId={providerId}
        message="The account was signed in, but the profile color could not be saved."
        refusal={null}
        onCancel={onCancel}
        onRetry={onRetryFinalize}
      />
    );
  }

  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-foreground/3 p-3 text-ui-sm text-muted-foreground">
      <MutedAgentSpinner />
      <span>{finalizing ? "Finishing profile setup" : "Signed in"}</span>
    </div>
  );
}

function signInAccountBody({
  providerId,
  flowState,
  settingUp,
}: {
  readonly providerId: ProviderCliState["providerId"];
  readonly flowState: ProviderProfileLoginFlowState;
  readonly settingUp: boolean;
}): ReactNode {
  switch (flowState.kind) {
    case "already-signed-in":
      return (
        <AlreadySignedInBody
          providerId={providerId}
          profile={flowState.profile}
        />
      );
    case "list-unread":
    case "profile-pending":
    case "removed":
      return (
        <p className="text-ui-sm text-muted-foreground">
          {PROVIDER_DISPLAY_NAMES[providerId]}
        </p>
      );
    case "identity":
      return settingUp ? (
        <ProfileAccountRow
          providerId={providerId}
          profile={flowState.profile}
        />
      ) : null;
    default:
      return null;
  }
}

export function SignInCard({
  disabled,
  checking,
  onSignIn,
}: {
  readonly disabled: boolean;
  /** Held while it is still being found out whether this sign-in can start. */
  readonly checking: boolean;
  readonly onSignIn: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={SIGN_IN_TEXT}
      className="group flex w-full items-center gap-3 rounded-lg border border-border/60 bg-foreground/3 p-3 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50"
      disabled={disabled}
      onClick={onSignIn}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/60 transition-colors group-hover:text-foreground">
        <LogIn className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-ui-sm font-medium text-foreground">
          {SIGN_IN_TEXT}
        </span>
        <span className="block text-ui-xs text-muted-foreground">
          Sign in to the account this profile should use.
        </span>
      </span>
      {checking ? (
        <MutedAgentSpinner />
      ) : (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      )}
    </button>
  );
}

export function ProfileAccountRow({
  providerId,
  profile,
}: {
  readonly providerId: ProviderCliState["providerId"];
  readonly profile: ProviderProfile;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-ui-sm">
      <span className="flex min-w-0 items-center gap-2">
        <AccentDot
          profileId={profile.profileId}
          accentColor={profile.accentColor}
          label={profile.label}
          variant="inline"
          size="default"
          className={undefined}
        />
        <span className="min-w-0 truncate font-medium text-foreground">
          {profile.label}
        </span>
      </span>
      <span className="shrink-0 text-muted-foreground">
        {PROVIDER_DISPLAY_NAMES[providerId]}
      </span>
    </div>
  );
}

function AlreadySignedInBody({
  providerId,
  profile,
}: {
  readonly providerId: ProviderCliState["providerId"];
  readonly profile: ProviderProfile;
}): ReactNode {
  return <ProfileAccountRow providerId={providerId} profile={profile} />;
}

function FooterSentence({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <p
      role="status"
      className="min-w-0 text-ui-sm text-foreground sm:order-first sm:mr-auto sm:self-center"
    >
      {children}
    </p>
  );
}

function AddProfileOutcomeFooter({
  flowState,
  sameAccountProfileId,
  offersSignIns,
  showsSignedIn,
  finalizing,
  onUse,
  onSignInWithAnother,
  listRereadPending,
  onRetryListRead,
  onDone,
}: {
  readonly flowState: ProviderProfileLoginFlowState;
  readonly sameAccountProfileId: string | null;
  readonly offersSignIns: boolean;
  readonly showsSignedIn: boolean;
  readonly finalizing: boolean;
  readonly onUse: (profile: ProviderProfile) => void;
  readonly onSignInWithAnother: () => void;
  readonly listRereadPending: boolean;
  readonly onRetryListRead: () => void;
  readonly onDone: () => void;
}): ReactNode {
  const resultSentence = resultWithoutRow(flowState);
  if (resultSentence !== null) {
    return (
      <DialogFooter>
        <FooterSentence>{resultSentence}</FooterSentence>
        <Button type="button" size="sm" onClick={onDone}>
          Done
        </Button>
      </DialogFooter>
    );
  }
  if (!offersSignIns) return null;
  if (flowState.kind === "list-unread") {
    return (
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={listRereadPending}
          onClick={onRetryListRead}
        >
          {listRereadPending ? <MutedAgentSpinner /> : null}
          Retry
        </Button>
        <FooterSentence>{PROVIDER_STATE_UNREADABLE_COPY}</FooterSentence>
      </DialogFooter>
    );
  }
  if (
    flowState.kind === "identity" &&
    flowState.existingProfileId === null &&
    showsSignedIn
  ) {
    return (
      <DialogFooter>
        {finalizing ? <MutedAgentSpinner /> : null}
        <FooterSentence>
          {signedInAsText(flowState.profile.label)}
        </FooterSentence>
      </DialogFooter>
    );
  }
  if (flowState.kind === "already-signed-in") {
    const { profile } = flowState;
    if (sameAccountProfileId === profile.profileId) {
      return (
        <DialogFooter>
          <FooterSentence>
            {alreadySignedInAsText(profile.label)}
          </FooterSentence>
          <Button type="button" size="sm" onClick={onDone}>
            Done
          </Button>
        </DialogFooter>
      );
    }
    return (
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onSignInWithAnother}
        >
          {SIGN_IN_WITH_ANOTHER_TEXT}
        </Button>
        <Button type="button" size="sm" onClick={() => onUse(profile)}>
          {USE_PROFILE_TEXT}
        </Button>
        <FooterSentence>{alreadySignedInAsText(profile.label)}</FooterSentence>
      </DialogFooter>
    );
  }
  return null;
}

export function DuplicateAccountNotice({
  profile,
}: {
  readonly profile: ProviderProfile;
}): ReactNode {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-warning-foreground">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        <div className="text-ui-sm font-medium">
          {alreadySignedInAsText(profile.label)}
        </div>
        <p className="mt-0.5 text-ui-xs leading-relaxed">
          {profile.label} already uses this account and organization. Sign in
          again and choose a different organization.
        </p>
      </div>
    </div>
  );
}

function AddProfileNamingStep({
  profile,
  collisionProfile,
  error,
  recordFailure,
  emailRevealed,
  setEmailRevealed,
}: {
  readonly profile: ProviderProfile;
  readonly collisionProfile: ProviderProfile;
  readonly error: Error | null;
  readonly recordFailure: Error | null;
  readonly emailRevealed: boolean;
  readonly setEmailRevealed: (value: boolean) => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3">
      <AddProfileIdentityStep
        profile={profile}
        duplicateLabel={null}
        emailRevealed={emailRevealed}
        setEmailRevealed={setEmailRevealed}
      />
      <p className="text-ui-xs leading-relaxed text-muted-foreground">
        {profileDisplayLabel(collisionProfile)} already uses this email. Name
        this profile so you can tell them apart.
      </p>
      {error !== null ? (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-ui-xs text-destructive">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {recordFailure === null
              ? "Couldn't save the name. Try again."
              : recordFailure.message}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function ShareSkillsAndPluginsField({
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (value: boolean) => void;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-ui-sm text-muted-foreground">
      <Checkbox
        id={id}
        aria-label="Use local sign-in skills and plugins"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <label
        htmlFor={id}
        className="flex min-w-0 cursor-pointer flex-col gap-0.5 select-none"
      >
        <span className="text-foreground">Use terminal skills and plugins</span>
        <span>
          Share the local sign-in&apos;s installed skills and plugins with this
          profile.
        </span>
      </label>
    </div>
  );
}

export function WaitingStepDeviceCode(props: {
  readonly processingCode: boolean;
  readonly userCode: string | null;
}): ReactNode {
  if (props.processingCode || props.userCode === null) return null;
  const { userCode } = props;
  return (
    <div className="flex flex-wrap items-center gap-2 pl-6">
      <code className="rounded-md border border-border/60 bg-foreground/5 px-2.5 py-1 font-mono text-ui tracking-[0.12em] text-foreground">
        {userCode}
      </code>
      <SignInCopyIconButton value={userCode} kind="code" variant="outline" />
    </div>
  );
}

export function WaitingStepUrlActions(props: {
  readonly processingCode: boolean;
  readonly loginUrl: string | null;
  readonly autoOpen: boolean;
  readonly onOpenExternalLink: (url: string) => void;
}): ReactNode {
  if (props.processingCode || props.loginUrl === null) return null;
  const { loginUrl, autoOpen, onOpenExternalLink } = props;
  return (
    <div className="flex flex-wrap items-center gap-2 pl-6">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onOpenExternalLink(loginUrl)}
      >
        <ExternalLink className="size-3.5" />
        {openBrowserLabel(autoOpen)}
      </Button>
      <SignInCopyIconButton value={loginUrl} kind="link" variant="outline" />
    </div>
  );
}

function WaitingStepPasteFallback(props: {
  readonly waiting: boolean;
  readonly processingCode: boolean;
  readonly userCode: string | null;
  readonly cancelRequested: boolean;
  readonly codePaste: ProviderProfileLoginFlowCodePaste;
}): ReactNode {
  if (!props.waiting || !props.codePaste.enabled || props.userCode !== null) {
    return null;
  }
  return (
    <div className="border-t border-border/50 pt-3">
      {props.processingCode ||
      props.codePaste.providerId === "antigravity" ? null : (
        <div className="mb-2">
          <p className="text-ui-xs font-medium text-foreground">
            Didn&apos;t return automatically?
          </p>
          <p className="mt-0.5 text-ui-xs text-muted-foreground">
            If the browser shows a code, paste it here.
          </p>
        </div>
      )}
      <CodePasteField
        key={props.codePaste.attemptId}
        codePaste={props.codePaste}
        disabled={props.cancelRequested}
        visibleLabel={false}
      />
    </div>
  );
}

export function AddProfileWaitingStep({
  loginUrl,
  userCode,
  loginCapability,
  isLocalHost,
  queuePending,
  startingCopy,
  cancelRequested,
  cancelPending,
  cancelDisabled,
  waiting,
  readerCount,
  codePaste,
  onOpenExternalLink,
  onCancel,
}: {
  readonly loginUrl: string | null;
  readonly userCode: string | null;
  /** Read only for `selfOpensBrowser` - whether this provider's own child
   *  already opened a browser, which decides whether the GUI opens one too.
   *  `userCode` above is still the paste-flow signal and is NOT that fact. */
  readonly loginCapability: ProviderCliState["loginCapability"] | null;
  readonly isLocalHost: boolean;
  readonly queuePending: boolean;
  /** The flow's `startingCopy`: what a slow start says instead of "Opening
   *  the sign-in page…". */
  readonly startingCopy: ProviderLoginStartCopy | null;
  readonly cancelRequested: boolean;
  readonly cancelPending: boolean;
  readonly cancelDisabled: boolean;
  /** True only once the flow has reached `waiting` (a live profileId/child
   *  exists). The paste field renders only then - during `starting` there
   *  is nothing yet for a submit to reach, and rendering it anyway would
   *  let a user's paste silently lock the field without ever being sent.
   */
  readonly waiting: boolean;
  readonly readerCount?: number;
  readonly codePaste: ProviderProfileLoginFlowCodePaste;
  readonly onOpenExternalLink: (url: string) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const { autoOpen, antigravityCode } = useAutoOpenLoginUrl({
    isLocalHost,
    loginCapability,
    loginUrl,
    codePaste,
    onOpen: onOpenExternalLink,
  });
  const processingCode = codePaste.phase !== "idle";
  const deviceCode = userCode !== null;
  const { title, guidance } = waitingStepCopy({
    phase: codePaste.phase,
    antigravityCode,
    queuePending,
    startingCopy,
    cancelRequested,
    deviceCode,
  });

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      {codePaste.restartNotice !== null ? (
        <CodePasteRestartNotice message={codePaste.restartNotice} />
      ) : null}
      <div className="flex items-start gap-2.5">
        <MutedAgentSpinner />
        <div className="min-w-0">
          <div className="text-ui-sm font-medium text-foreground">
            {readerCount === undefined
              ? title
              : `Waiting for ${readerCount} ${readerCount === 1 ? "agent" : "agents"} on this profile`}
          </div>
          {readerCount === undefined && guidance !== null ? (
            <p className="mt-0.5 text-ui-xs leading-relaxed text-muted-foreground">
              {guidance}
            </p>
          ) : null}
        </div>
      </div>

      <WaitingStepDeviceCode
        processingCode={processingCode}
        userCode={userCode}
      />
      <WaitingStepUrlActions
        processingCode={processingCode}
        loginUrl={loginUrl}
        autoOpen={autoOpen}
        onOpenExternalLink={onOpenExternalLink}
      />
      <WaitingStepPasteFallback
        waiting={waiting}
        processingCode={processingCode}
        userCode={userCode}
        cancelRequested={cancelRequested}
        codePaste={codePaste}
      />

      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          variant="destructive"
          aria-label="Cancel sign-in"
          disabled={cancelRequested || cancelPending || cancelDisabled}
          onClick={onCancel}
        >
          {cancelPending ? <MutedAgentSpinner /> : null}
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function AddProfileIdentityStep({
  profile,
  duplicateLabel,
  emailRevealed,
  setEmailRevealed,
}: {
  readonly profile: ProviderProfile;
  readonly duplicateLabel: string | null;
  readonly emailRevealed: boolean;
  readonly setEmailRevealed: (value: boolean) => void;
}): ReactNode {
  const email = profile.identity?.email ?? null;
  const tier = profile.identity?.tier ?? null;
  let identityText = "Authenticated profile";
  if (email !== null) {
    identityText = emailRevealed ? email : redactEmail(email);
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-md border border-border/60 bg-foreground/3 p-3">
        <div className="text-ui-xs font-medium uppercase text-muted-foreground">
          Signed in as
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
          <span className="min-w-0 truncate font-medium text-foreground">
            {identityText}
          </span>
          {email !== null ? (
            <button
              type="button"
              aria-label={emailRevealed ? "Hide email" : "Reveal email"}
              className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              onClick={() => setEmailRevealed(!emailRevealed)}
            >
              {emailRevealed ? (
                <EyeOff className="size-3.5" />
              ) : (
                <Eye className="size-3.5" />
              )}
            </button>
          ) : null}
          {tier !== null && tier.length > 0 ? (
            <Badge variant="outline" className="h-5" size="xs">
              {tier}
            </Badge>
          ) : null}
        </div>
      </div>
      {duplicateLabel !== null ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-ui-xs text-warning-foreground">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>This is the same account as {duplicateLabel}.</span>
        </div>
      ) : null}
    </div>
  );
}

export function AddProfileFailureStep({
  providerId,
  message,
  refusal,
  onCancel,
  onRetry,
}: {
  readonly providerId: ProviderCliState["providerId"];
  readonly message: string;
  readonly refusal: ProviderLoginRefusal | null;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-ui-sm text-destructive">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        {refusal === null ? (
          <span>{message}</span>
        ) : (
          <ProviderLoginRefusalMessage
            providerId={providerId}
            refusal={refusal}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <ProviderLoginRefusalAction refusal={refusal} />
        <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
          {providerLoginRetryLabel(refusal, "Retry")}
        </Button>
        <ReportIssueAction
          context={createReportIssueContext({
            title: "Provider sign-in failed",
            message: null,
            code: null,
            source: "Add profile",
          })}
          presentation="link"
          className={undefined}
        />
      </div>
    </div>
  );
}

/**
 * The profiles a new one is told apart from by color. One that joins an
 * environment is seen on all its computers, so this computer's own sign-ins
 * hold no color back from it.
 */
function profilesBesideNewOne(
  profiles: readonly ProviderProfile[],
  joinsEnvironment: boolean,
): readonly ProviderProfile[] {
  return joinsEnvironment
    ? profiles.filter((profile) => profileUsesRecord(profile))
    : profiles;
}

/**
 * Another active profile of the same provider sharing `profile`'s email -
 * the split-by-organization case (same Anthropic account, different
 * subscription/org) the naming step exists for. Independent of the host's
 * `duplicateOfProfileId` verdict, which is org-aware and deliberately does
 * NOT mark this pair - this check only needs "tell them apart", not "are
 * these the same account".
 */
function findEmailCollisionProfile(
  profiles: readonly ProviderProfile[],
  profile: ProviderProfile,
): ProviderProfile | null {
  const email = profile.identity?.email ?? null;
  if (email === null) return null;
  const normalized = email.toLowerCase();
  return (
    profiles.find((candidate) => {
      const candidateEmail = candidate.identity?.email ?? null;
      return (
        candidate.profileId !== profile.profileId &&
        candidateEmail !== null &&
        candidateEmail.toLowerCase() === normalized
      );
    }) ?? null
  );
}

interface DialogLockState {
  readonly finalizing: boolean;
  readonly dismissalLocked: boolean;
}

/** Same complexity-budget rationale as `resolveNamingStep` below. */
function resolveDialogLockState({
  flowState,
  commitPending,
  recolorPending,
  recolorError,
  renamePending,
  renameError,
}: {
  readonly flowState: ProviderProfileLoginFlowState;
  readonly commitPending: boolean;
  readonly recolorPending: boolean;
  readonly recolorError: Error | null;
  readonly renamePending: boolean;
  readonly renameError: Error | null;
}): DialogLockState {
  const finalizing = recolorPending || renamePending;
  const identityCompletionPending =
    flowState.kind === "identity" &&
    flowState.existingProfileId === null &&
    recolorError === null &&
    renameError === null;
  return {
    finalizing,
    dismissalLocked: commitPending || finalizing || identityCompletionPending,
  };
}

/** Only a named sign-in outcome makes the naming step a record action. */
function useAddProfileRename(
  client: HostClient<HostRpcRegistry> | null,
  providerId: ProviderCliState["providerId"],
  flowState: ProviderProfileLoginFlowState,
  offersSignIns: boolean,
) {
  const local = useRenameProviderProfileForClient(client);
  const recordProfileId =
    offersSignIns && flowState.kind === "identity"
      ? flowState.recordProfileId
      : null;
  const record = useNameProfileRecordForClient(
    client,
    providerId,
    flowState.kind === "identity" ? flowState.recordEnvironmentId : undefined,
  );
  return {
    mutation: recordProfileId === null ? local : record,
    recordFailure: recordProfileId === null ? null : record.error,
  };
}

/** A profile the environment holds takes its color there, as in Edit profile. */
function useAddProfileRecolor(
  client: HostClient<HostRpcRegistry> | null,
  providerId: ProviderCliState["providerId"],
  flowState: ProviderProfileLoginFlowState,
) {
  const signedIn = flowState.kind === "identity" ? flowState : null;
  return useAccountProfileRecolorForClient(
    client,
    providerId,
    signedIn?.profile ?? null,
    signedIn?.recordEnvironmentId,
  );
}

interface NamingStepState {
  readonly profile: ProviderProfile;
  readonly collisionProfile: ProviderProfile;
}

/** Pulled out of the dialog component to keep its own branching out of the
 *  component's cyclomatic complexity count (react-doctor/eslint `complexity`
 *  budget) - see `naming`'s call site for what this gates. */
function resolveNamingStep(
  flowState: ProviderProfileLoginFlowState,
  namingCommittedFor: string | null,
): NamingStepState | null {
  if (
    flowState.kind !== "identity" ||
    flowState.existingProfileId !== null ||
    namingCommittedFor === flowState.profileId
  ) {
    return null;
  }
  const collisionProfile = findEmailCollisionProfile(
    flowState.profiles,
    flowState.profile,
  );
  return collisionProfile === null
    ? null
    : { profile: flowState.profile, collisionProfile };
}

/** What the computer said of this provider; `checking` until it has answered. */
function signInComputer(state: ProviderCliState | null): {
  readonly checking: boolean;
  readonly loginCapability: ProviderCliState["loginCapability"] | null;
  readonly antigravityCli: ProviderCliState["antigravityCli"];
  readonly hostBlock: ProviderHostBlock | null;
} {
  if (state === null)
    return {
      checking: true,
      loginCapability: null,
      antigravityCli: undefined,
      hostBlock: null,
    };
  return {
    checking: false,
    loginCapability: state.loginCapability,
    antigravityCli: state.antigravityCli,
    hostBlock: providerHostBlock(state, "sign-in-and-enable"),
  };
}

/** A person leaving an environment has no form, so only the result shows. */
function showsSetupForm(
  target: ProviderLoginTarget | null,
  result: ProviderTargetLoginResult | null,
): boolean {
  return result === null || target?.kind === "environment";
}

/** The sign-in's place in the form, empty once its result is in the footer. */
function AddProfileSignInSlot(props: {
  readonly blocked: ReactNode | null;
  readonly settled: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (props.blocked !== null) return props.blocked;
  return props.settled ? null : props.children;
}

function AddProfileUnstartedFooter(props: {
  readonly blocked: boolean;
  readonly flowState: ProviderProfileLoginFlowState;
  readonly onClose: () => void;
}): ReactNode {
  if (!props.blocked && props.flowState.kind !== "start") return null;
  return (
    <DialogFooter>
      <Button
        type="button"
        size="sm"
        variant={props.blocked ? "default" : "ghost"}
        onClick={props.onClose}
      >
        {props.blocked ? "Done" : "Cancel"}
      </Button>
    </DialogFooter>
  );
}

function destinationResult(
  state: ProviderProfileLoginFlowState,
  blocked: ReactNode | null,
): ProviderTargetLoginResult | null {
  if (blocked !== null) return null;
  return state.kind === "target-refused" || state.kind === "target-outcome"
    ? state
    : null;
}

function AddProfileSetupFields(props: {
  readonly target: ProviderLoginTarget | null;
  readonly profiles: readonly ProviderProfile[];
  readonly label: string;
  readonly onLabelChange: (label: string) => void;
  readonly accentColor: ProviderProfileAccentColor;
  readonly onAccentColorChange: (color: ProviderProfileAccentColor) => void;
  readonly linking: boolean;
  readonly blocked: boolean;
  readonly naming: boolean;
  readonly finalizing: boolean;
  readonly supportsShareSkillsAndPlugins: boolean;
  readonly shareSkillsAndPlugins: boolean;
  readonly onShareSkillsAndPluginsChange: (value: boolean) => void;
}): ReactNode {
  if (props.target?.kind === "leave-to-local") return null;
  return (
    <>
      <ProviderProfileCard
        profile={null}
        profiles={props.profiles}
        label={props.label}
        onLabelChange={props.onLabelChange}
        selectedColor={props.accentColor}
        onSelectColor={props.onAccentColorChange}
        disabled={
          (props.linking && !props.naming) || props.finalizing || props.blocked
        }
      />
      {props.supportsShareSkillsAndPlugins ? (
        <ShareSkillsAndPluginsField
          checked={props.shareSkillsAndPlugins}
          disabled={props.linking || props.finalizing || props.blocked}
          onCheckedChange={props.onShareSkillsAndPluginsChange}
        />
      ) : null}
    </>
  );
}

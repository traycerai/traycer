import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import {
  SettingsSaveSignInEndedError,
  reportedSaveFailure,
} from "@/lib/environment/settings-save-follow";
import {
  pressedSignInEnded,
  useAuthSavePress,
} from "@/hooks/environment/use-environment-cloud";
import { useSignOutProviderProfile } from "@/hooks/providers/use-sign-out-provider-profile-mutation";
import {
  brokeredProfileConnection,
  useSignOutBrokeredProfile,
} from "@/hooks/providers/use-sign-out-brokered-profile-mutation";
import { useProfileRecordPersonAction } from "@/hooks/providers/use-profile-record-person-action-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ChevronRight, RefreshCw } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderProfile,
  type ProviderProfileAccentColor,
  type ProviderProfileApiKeyState,
} from "@traycer/protocol/host/provider-schemas";
import { providerApiKeyPlaceholder } from "@/lib/providers/provider-api-key-placeholder";
import { CopyTextButton } from "@/components/copy-text-button";
import {
  profileCommitId,
  profileUsesRecord,
  profileDisplayLabel,
  profileEnablementTooltipText,
  profileEligibilityToggleDisabledReason,
  removedProfilesForProvider,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useClearProviderProfileApiKey } from "@/hooks/providers/use-clear-provider-profile-api-key-mutation";
import { useSetProviderProfileApiKey } from "@/hooks/providers/use-set-provider-profile-api-key-mutation";
import { useAccountProfileRecolorForClient } from "@/hooks/providers/use-account-profile-recolor";
import { useRemoveProviderProfile } from "@/hooks/providers/use-remove-provider-profile-mutation";
import { useNameProfileRecordForClient } from "@/hooks/providers/use-name-profile-record-mutation";
import { useRenameProviderProfile } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { SettingsSaveEditorProvider } from "@/providers/settings-save-editor-provider";
import { useProvidersAnswerProfileNameForClient } from "@/hooks/providers/use-providers-answer-profile-name-mutation";
import {
  listOffersSignIns,
  profileOtherNames,
} from "@/components/providers/provider-profile-model";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import {
  REMOVED_PROFILE_PIN_TEXT,
  SIGN_IN_AGAIN_DIALOG_TITLE,
} from "@/components/providers/profile-sync-copy";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCachedProviderProfilesReader } from "@/hooks/providers/use-cached-providers-list";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import {
  ProviderProfileReauthPanel,
  type ReauthSignInOutcomes,
} from "./provider-profile-reauth-panel";
import {
  usePersonalHostName,
  usePersonalHostState,
  usePersonalPageHost,
} from "@/components/settings/personal/personal-page-context";
import {
  deviceProfileKeyCustodyLine,
  hostRunsPersonal,
} from "@/lib/providers/provider-key-custody";
import { ProfileEditDialogPresentation } from "./profile-edit-dialog-presentation";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { ProfilePersonActionConfirmation } from "./profile-person-action-confirmation";
import { profilePersonActionLabel } from "@traycer-clients/shared/providers/profile-person-action-copy";

type ProviderId = ProviderCliState["providerId"];

const TERMINAL_PROFILE_REMOVE_DISABLED_REASON =
  "This profile uses your default CLI login and cannot be removed.";

const PROFILE_REMOVE_PRESENTATION = {
  ambient: {
    ariaLabel: `Remove profile. ${TERMINAL_PROFILE_REMOVE_DISABLED_REASON}`,
    disabledReason: TERMINAL_PROFILE_REMOVE_DISABLED_REASON,
  },
  managed: {
    ariaLabel: "Remove profile",
    disabledReason: null,
  },
} as const;

/**
 * One press for a whole Save. `begin` takes it as the Save starts; the
 * recolour after its rename asks the answer `begin` gave, which is true while
 * the Save's sign-in is current. Once it has ended, the colour is never sent
 * and `notSent` holds it.
 */
function useSaveRecolorPress(): {
  readonly begin: () => () => boolean;
  readonly notSent: Error | null;
} {
  const savePress = useAuthSavePress(useHostBinding()?.auth ?? null);
  const [notSent, setNotSent] = useState<Error | null>(null);
  const begin = (): (() => boolean) => {
    const pressed = savePress();
    setNotSent(null);
    return () => {
      if (!pressedSignInEnded(pressed)) return true;
      setNotSent(
        new SettingsSaveSignInEndedError(
          "profile-records.color",
          pressed.notice,
          null,
          null,
        ),
      );
      return false;
    };
  };
  return { begin, notSent };
}

function ProfileEditErrors(props: {
  readonly renameError: Error | null;
  readonly recolorError: Error | null;
  /** A Save's colour not sent because its sign-in ended after the rename. */
  readonly recolorNotSent: Error | null;
  readonly removeError: Error | null;
}): ReactNode {
  const editError =
    props.renameError ?? props.recolorNotSent ?? props.recolorError;
  return (
    <>
      {editError !== null ? (
        <p className="text-ui-xs text-destructive">{editError.message}</p>
      ) : null}
      {props.removeError !== null ? (
        <p className="text-ui-xs text-destructive">
          {props.removeError.message}
        </p>
      ) : null}
    </>
  );
}

function profileEditDialogCopy(
  profile: ProviderProfile,
  startInReauth: boolean,
  offersSignIns: boolean,
) {
  if (startInReauth) {
    return {
      title: offersSignIns
        ? SIGN_IN_AGAIN_DIALOG_TITLE
        : `Sign in to ${profileDisplayLabel(profile)}`,
      description: "Reconnect this profile without changing its name or color.",
    };
  }
  return {
    title: "Edit profile",
    description: `Update how ${profileDisplayLabel(profile)} appears and which account it uses.`,
  };
}

function signedInMessage(profile: ProviderProfile): string {
  const email = profile.identity?.email ?? null;
  if (email !== null) return `Signed in as ${redactEmail(email)}`;
  return `Signed in to ${profileDisplayLabel(profile)}`;
}

function ProfileEligibilityEditor(props: {
  readonly profile: ProviderProfile;
  readonly available: boolean;
  readonly pending: boolean;
  readonly disabledReason: string | null;
  readonly onSetEnabled: (enabled: boolean) => void;
}): ReactNode {
  if (!props.available) return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-foreground/3 p-3">
      <div className="min-w-0">
        <div className="text-ui-sm font-medium text-foreground">
          Allow agents to use this profile
        </div>
        <div className="text-ui-xs text-muted-foreground">
          {props.profile.enabled ? "Enabled" : "Disabled"}. Disabled profiles
          stay visible but cannot start new work.
        </div>
      </div>
      <TooltipWrapper
        label={profileEnablementTooltipText(
          props.profile.enabled,
          props.disabledReason,
        )}
        side="left"
        sideOffset={6}
        align={undefined}
      >
        <span className="inline-flex shrink-0">
          <Switch
            aria-label={`Allow agents to use ${profileDisplayLabel(props.profile)}`}
            checked={props.profile.enabled}
            disabled={props.pending}
            aria-disabled={props.disabledReason !== null || undefined}
            onCheckedChange={(enabled) => {
              if (props.disabledReason !== null) return;
              props.onSetEnabled(enabled);
            }}
          />
        </span>
      </TooltipWrapper>
    </div>
  );
}

function ProfileLaunchCommandBlock(props: {
  readonly providerId: ProviderId;
  readonly launchCommand: ProviderProfile["launchCommand"];
}): ReactNode {
  const launchCommand = props.launchCommand ?? null;
  if (launchCommand === null) return null;
  const providerLabel = PROVIDER_DISPLAY_NAMES[props.providerId];

  return (
    <div className="space-y-2 rounded-lg border border-border/60 p-3">
      <div className="space-y-0.5">
        <div className="text-ui-sm font-medium text-foreground">
          Open from terminal
        </div>
        <p className="text-pretty text-ui-xs leading-relaxed text-muted-foreground">
          Run this command on this host to open {providerLabel} with this
          profile.
        </p>
      </div>
      <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/5 px-2 py-1.5">
        <span className="shrink-0 font-mono text-code-xs text-muted-foreground">
          {launchCommand.shell === "powershell" ? "PowerShell" : "sh"}
        </span>
        <code
          aria-label={`${providerLabel} profile launch command`}
          className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-code-xs text-foreground"
        >
          {launchCommand.command}
        </code>
        <CopyTextButton
          value={launchCommand.command}
          label={null}
          ariaLabel={`Copy ${providerLabel} profile launch command`}
          disabled={false}
        />
      </div>
    </div>
  );
}

/**
 * THE THREE-STATE GATE for the per-profile API-key form. Returns the state to
 * render a form FROM, or null for "no form here". The states are not
 * interchangeable:
 *
 * - **absent or `null` -> UNKNOWN.** The field is
 *   `.nullable().catch(null).optional()`, so a host that predates it decodes to
 *   `undefined` and a malformed one to `null`. Both mean "this host never told
 *   us", and such a host also predates `providers.setProfileApiKey` /
 *   `clearProfileApiKey` - which sit OFF the released floor and answer
 *   `E_HOST_UNSUPPORTED`. Rendering a form here would be offered-then-failed.
 * - **`supported: false` -> no form.** `supported` is a property of the
 *   provider-and-kind pair, not of the account: a provider whose key method
 *   exists only for Traycer-owned directories reports false on its AMBIENT row,
 *   because writing a key there would reconfigure a config directory shared
 *   with the user's other clients. So the gate reads this flag and never the
 *   provider id.
 * - **`supported: true` -> form**, with `configured` choosing Replace/Remove
 *   over Add.
 *
 * A PURE FUNCTION the DIALOG applies, rather than an early return inside the
 * form component, and that placement is load-bearing: it makes the gate a MOUNT
 * decision, so the two mutation hooks below only ever run on a host that has
 * the methods. A form component that gated itself would still have called
 * `useQueryClient` on every profile in every surface that opens this dialog -
 * which is exactly what broke the sibling panel suites, none of which wrap this
 * dialog in a `QueryClientProvider` because no profile in their fixtures has a
 * key method.
 */
function profileApiKeyFormState(
  profile: ProviderProfile,
  switchingAccount: boolean,
): ProviderProfileApiKeyState | null {
  // `switchingAccount` belongs to this decision rather than to the JSX: while
  // the reauth panel is up, the form must not be on screen at all (two
  // sign-in mechanisms at once), and that is the same "should this mount"
  // question as the three states below - not a separate rendering concern.
  if (switchingAccount) return null;
  const apiKey = profile.apiKey ?? null;
  if (apiKey === null || !apiKey.supported) return null;
  return apiKey;
}

/** The host a key's custody line names, and whether it runs Personal. */
function useKeyCustodyHost(): {
  readonly hostName: string;
  readonly runsPersonal: boolean;
} {
  const hostName = usePersonalHostName() ?? "this computer";
  const hostState = usePersonalHostState();
  return {
    hostName,
    runsPersonal: hostRunsPersonal(
      hostState?.kind === "ready" ? hostState.status.principal : null,
    ),
  };
}

/**
 * Per-profile API-key paste form. Only mounted for a `supported: true` state -
 * see `profileApiKeyFormState`, which is the gate.
 *
 * A stored key is never echoed back - `providerProfileApiKeyStateSchema`
 * carries two booleans and nothing else - so the field starts empty on every
 * open and the placeholder, not a masked value, is what says one is stored.
 *
 * The draft is OWNED BY THE DIALOG for the same reason `ProviderApiKeySection`
 * pushes its draft up to `ProviderDetail`: this section unmounts while the
 * reauth panel is up, and a locally-held draft would silently blank a key the
 * user had already pasted.
 */
function ProfileApiKeyForm(props: {
  readonly providerId: ProviderId;
  readonly profile: ProviderProfile;
  readonly apiKey: ProviderProfileApiKeyState;
  readonly disabled: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
}): ReactNode {
  const inputId = useId();
  // Both clears are MUTATION-level, not `mutate(vars, { onSuccess })`.
  //
  // This section unmounts while the reauth panel is up (`switchingAccount` in
  // `profileApiKeyFormState`), and TanStack drops the per-`mutate` callbacks of
  // an observer that has lost its listeners - so Remove key followed by Switch
  // account would settle with the draft never cleared. Cancelling reauth then
  // remounts the form on a now-unconfigured profile with the removed secret
  // still in the field and an ENABLED "Add key": one Enter restores exactly
  // what was just deleted.
  //
  // The draft lives on the dialog, which stays mounted throughout, so the
  // callback still has somewhere to write after this section is gone.
  const onDraftChange = props.onDraftChange;
  const onSaved = (): void => {
    onDraftChange("");
  };
  const submittedApiKey = useSubmittedSecretInput<string>(
    "Profile key input is unavailable.",
  );
  const setApiKey = useSetProviderProfileApiKey(
    submittedApiKey.read,
    submittedApiKey.clear,
    onSaved,
  );
  const clearApiKey = useClearProviderProfileApiKey(onSaved);
  const { hostName, runsPersonal } = useKeyCustodyHost();

  const apiKey = props.apiKey;
  const trimmed = props.draft.trim();
  const busy = setApiKey.isPending || clearApiKey.isPending || props.disabled;
  const saveLabel = apiKey.configured ? "Replace key" : "Add key";
  const error = setApiKey.error ?? clearApiKey.error;

  const onSave = (): void => {
    // `min(1)` on the wire: an empty paste is a slip, and the host refuses it
    // rather than reading it as a clear. Refuse it here too so the slip never
    // becomes a round trip.
    if (busy || trimmed.length === 0) return;
    // Drop the sibling's error before starting: the two are separate observers,
    // so a failure from one otherwise outlives the other's success and gets
    // rendered underneath a profile whose state contradicts it. Only the most
    // recently attempted mutation should be able to speak.
    clearApiKey.reset();
    submittedApiKey.set(trimmed);
    setApiKey.mutate({
      providerId: props.providerId,
      profileId: props.profile.profileId,
    });
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="text-ui-sm font-medium text-foreground"
        >
          API key
        </label>
        <span className="text-ui-xs text-muted-foreground">
          {apiKey.configured ? "Key set" : "Not set"}
        </span>
      </div>
      <div className="flex w-full flex-wrap items-center gap-2">
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          className="w-full min-w-0 flex-1 basis-48"
          placeholder={
            apiKey.configured
              ? "Replace stored key…"
              : providerApiKeyPlaceholder(props.providerId)
          }
          value={props.draft}
          onChange={(event) => props.onDraftChange(event.target.value)}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === "Enter") onSave();
          }}
          font="mono"
          size="sm"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={onSave}
          disabled={busy || trimmed.length === 0}
        >
          {setApiKey.isPending ? <MutedAgentSpinner /> : null}
          {saveLabel}
        </Button>
        {apiKey.configured ? (
          <Button
            type="button"
            size="sm"
            variant="destructive-ghost"
            onClick={() => {
              if (busy) return;
              // Mirror of `onSave`: the sibling's stale failure must not
              // survive this attempt.
              setApiKey.reset();
              clearApiKey.mutate({
                providerId: props.providerId,
                profileId: props.profile.profileId,
              });
            }}
            disabled={busy}
          >
            {clearApiKey.isPending ? <MutedAgentSpinner /> : null}
            Remove key
          </Button>
        ) : null}
      </div>
      {/*
        A profile's key is never forwarded to Personal: it stays on the host
        that saved it, encrypted at rest (`encryptSecret`, AES-256-GCM, the key
        beside the ciphertext it opens), so the line names that host and makes
        no claim about anyone who can already read its config directory.

        No "falls back to <ENV_VAR>" clause, unlike the provider-level copy: a
        per-profile key has no env fallback, which is also why the profile's
        state carries no `source`.
      */}
      <p className="text-pretty text-ui-xs leading-relaxed text-muted-foreground">
        {deviceProfileKeyCustodyLine(hostName, runsPersonal)}
      </p>
      {error === null ? null : (
        <p className="text-ui-xs text-destructive">{error.message}</p>
      )}
    </div>
  );
}

/**
 * Why this account cannot be switched here, or null when it can. The host
 * names a sign-in method on the computer's own Antigravity account only while
 * the Antigravity CLI is signed in, and refuses another sign-in there.
 */
function switchAccountHeldReason(props: {
  readonly providerId: ProviderId;
  readonly profile: ProviderProfile;
  readonly offersSignIns: boolean;
  readonly canOauth: boolean;
  readonly oauthUnavailableHint: string | null;
}): string | null {
  if (!props.canOauth) {
    return (
      props.oauthUnavailableHint ??
      (props.offersSignIns
        ? "Switch account requires a local computer with browser sign-in available."
        : "Switch account requires a local host with browser sign-in available.")
    );
  }
  if (
    props.providerId === "antigravity" &&
    props.profile.kind === "ambient" &&
    (props.profile.antigravityAuthMethod ?? null) !== null
  ) {
    return "To use another account, sign out in the Antigravity CLI or add a profile.";
  }
  return null;
}

function ProfileEditAccountSection(props: {
  readonly providerId: ProviderId;
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly switchingAccount: boolean;
  readonly offersSignIns: boolean;
  readonly startInReauth: boolean;
  readonly isLocalHost: boolean;
  readonly canOauth: boolean;
  /** Why `canOauth` is false, from the same helper that decided it. */
  readonly oauthUnavailableHint: string | null;
  readonly savePending: boolean;
  readonly invalid: boolean;
  readonly onStartSwitchingAccount: () => void;
  readonly onCancelSwitchingAccount: () => void;
  readonly onCloseAfterSignIn: () => void;
  readonly onFinishSignIn: (profile: ProviderProfile) => void;
  readonly signInOutcomes: ReauthSignInOutcomes | null;
  readonly recordEnvironmentId: string | null;
}): ReactNode {
  if (props.switchingAccount) {
    return (
      <ProviderProfileReauthPanel
        state={props.state}
        profile={props.profile}
        isLocalHost={props.isLocalHost}
        onSameAccountReconnected={
          props.startInReauth ? props.onFinishSignIn : null
        }
        onCancel={props.onCancelSwitchingAccount}
        onDone={
          props.startInReauth
            ? props.onCloseAfterSignIn
            : props.onCancelSwitchingAccount
        }
        signInOutcomes={props.signInOutcomes}
        recordEnvironmentId={props.recordEnvironmentId}
      />
    );
  }

  const heldReason = switchAccountHeldReason(props);
  return (
    <>
      <ProfileLaunchCommandBlock
        providerId={props.providerId}
        launchCommand={props.profile.launchCommand}
      />
      <TooltipWrapper
        label={heldReason}
        side="top"
        sideOffset={6}
        align={undefined}
      >
        <span className="flex w-full">
          <button
            type="button"
            aria-label="Switch account"
            className="group flex w-full items-center gap-3 rounded-lg border border-border/60 bg-foreground/3 p-3 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={
              heldReason !== null ||
              props.savePending ||
              (!props.offersSignIns && props.invalid)
            }
            onClick={props.onStartSwitchingAccount}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground ring-1 ring-border/60 transition-colors group-hover:text-foreground">
              <RefreshCw className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-ui-sm font-medium text-foreground">
                Switch account
              </span>
              {props.offersSignIns ? null : (
                <span className="block text-ui-xs text-muted-foreground">
                  Sign in with a different account for this profile.
                </span>
              )}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
          </button>
        </span>
      </TooltipWrapper>
    </>
  );
}

function profileSignOutAvailable(
  profile: ProviderProfile,
  recordAccount: boolean,
  supported: boolean,
): boolean {
  if (profile.kind !== "managed") return false;
  if (recordAccount) return true;
  const custodyClass = profile.credentialHome?.custodyClass;
  return (
    supported &&
    profile.presence?.kind === "admitted" &&
    (custodyClass === "self-sufficient" || custodyClass === "brokered")
  );
}

function ProfileSignOutAction(props: {
  readonly providerId: ProviderId;
  readonly profile: ProviderProfile;
  readonly environmentName: string | null;
  readonly profileRecordsEnvironmentId: string | undefined;
  readonly recordAccount: boolean;
  readonly disabled: boolean;
  readonly onSignedOut: () => void;
}): ReactNode {
  const localSignOut = useSignOutProviderProfile();
  const recordSignOut = useProfileRecordPersonAction(
    "sign-out",
    props.profileRecordsEnvironmentId,
  );
  const signOut = props.recordAccount ? recordSignOut : localSignOut;
  // authn's disconnect runs on the person's sign-in, never the host's.
  const connection = props.recordAccount
    ? null
    : brokeredProfileConnection(props.providerId, props.profile);
  const brokeredSignOut = useSignOutBrokeredProfile();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const host = usePersonalPageHost();
  const supported = useHostSupportsMethod(
    host.hostId,
    "providers.signOutProfile",
  );
  const custodyClass = props.profile.credentialHome?.custodyClass;
  const recordAccount = props.recordAccount;
  if (!profileSignOutAvailable(props.profile, recordAccount, supported))
    return null;
  const environmentAccount = recordAccount || custodyClass === "brokered";
  const label = profilePersonActionLabel("sign-out");
  const signedOut = (): void => {
    setConfirmOpen(false);
    props.onSignedOut();
  };
  const submit = (): void => {
    if (connection === null) {
      signOut.mutate(
        { providerId: props.providerId, profileId: props.profile.profileId },
        { onSuccess: signedOut },
      );
      return;
    }
    brokeredSignOut.mutate(connection, { onSuccess: signedOut });
  };
  const pending = signOut.isPending || brokeredSignOut.isPending;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={props.disabled || pending}
        onClick={() => (environmentAccount ? setConfirmOpen(true) : submit())}
      >
        {pending ? <MutedAgentSpinner /> : null}
        {label}
      </Button>
      {environmentAccount ? (
        <ProfilePersonActionConfirmation
          action="sign-out"
          profileName={profileDisplayLabel(props.profile)}
          environmentName={props.environmentName}
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          isPending={pending}
          blockedReason={
            props.disabled
              ? "This profile is busy. Try again when it finishes."
              : null
          }
          onConfirm={submit}
        />
      ) : null}
    </>
  );
}

interface ProfileRename {
  readonly rename: (
    providerId: ProviderId,
    label: string,
    onRenamed: (label: string) => void,
  ) => void;
  readonly isPending: boolean;
  readonly error: Error | null;
}

/** A record's name is written on the person's session; local rows keep their calls. */
function useProfileRename(
  providerId: ProviderId,
  profile: ProviderProfile,
  environmentId: string | undefined,
): ProfileRename {
  const client = useHostClient();
  const usesRecord = profileUsesRecord(profile);
  const nameRecord = useNameProfileRecordForClient(
    client,
    providerId,
    environmentId,
  );
  const renameProfile = useRenameProviderProfile();
  const answerProfileName = useProvidersAnswerProfileNameForClient(client);
  const answersName =
    useHostSupportsMethod(
      usePersonalPageHost().hostId,
      "providers.answerProfileName",
    ) && profileOtherNames(profile).length > 0;
  return {
    rename: (providerId, label, onRenamed) => {
      const request = { providerId, profileId: profile.profileId, label };
      const renameRequest = {
        ...request,
        enabled: profile.enabled,
        environmentProfileId: profile.environmentProfileId ?? null,
      };
      if (usesRecord) {
        nameRecord.mutate(renameRequest, { onSuccess: onRenamed });
        return;
      }
      if (answersName) {
        answerProfileName.mutate(request, {
          onSuccess: (data) => onRenamed(data.label),
        });
        return;
      }
      renameProfile.mutate(renameRequest, {
        onSuccess: () => onRenamed(label),
      });
    },
    isPending:
      nameRecord.isPending ||
      renameProfile.isPending ||
      answerProfileName.isPending,
    error: nameRecord.error ?? renameProfile.error ?? answerProfileName.error,
  };
}

function useReauthSignInOutcomes(
  source: {
    readonly providerId: ProviderId;
    readonly profile: ProviderProfile;
  },
  closeDialog: () => void,
  selectProfile: (profileId: string | null) => void,
  onSettledChange: (settled: boolean) => void,
): ReauthSignInOutcomes | null {
  const { providerId, profile } = source;
  const hostClient = useHostClient();
  const offersSignIns = listOffersSignIns(
    useProvidersList({ enabled: false, subscribed: false }).data,
  );
  const reader = useCachedProviderProfilesReader(hostClient, providerId);
  const openSwitchFlow = useProviderProfileAddFlowStore(
    (state) => state.openForSwitch,
  );
  const openAddFlow = useProviderProfileAddFlowStore(
    (state) => state.openForHarness,
  );
  if (!offersSignIns) return null;
  return {
    reader,
    onAddAsNewProfile: (reason) => {
      closeDialog();
      const hostId = hostClient.getActiveHostId();
      if (reason === "account-mismatch" && hostId !== null) {
        openSwitchFlow(
          providerIdToGuiHarnessId(providerId),
          hostId,
          profile.profileId,
          selectProfile,
        );
        return;
      }
      openAddFlow(
        providerIdToGuiHarnessId(providerId),
        hostClient.getActiveHostId(),
        selectProfile,
      );
    },
    onSettledChange,
  };
}

/** The list can name this computer's environment only when it is Personal. */
function useProfileEnvironmentName(
  profile: ProviderProfile,
  providersList:
    | ResponseOfMethod<HostRpcRegistry, "providers.list">
    | undefined,
): string | null {
  const presence = profile.credentialHome?.environmentPresence;
  const listedEnvironmentName = usePickedTeamLabel(
    presence?.scope === "environment" ? presence.environmentId : "",
  );
  if (presence?.scope === "environment") return listedEnvironmentName;
  return providersList?.scope === "personal" ? "Personal" : null;
}

/**
 * Hold edits while the account is absent from the current list.
 */
function UnavailableProfileDialog(props: {
  readonly profile: ProviderProfile;
  readonly removed: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{profileDisplayLabel(props.profile)}</DialogTitle>
          <DialogDescription>
            {props.removed ? REMOVED_PROFILE_PIN_TEXT : "Unavailable"}
          </DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}

function showUnavailableProfile(
  unavailable: boolean,
  switchingAccount: boolean,
  removePending: boolean,
): boolean {
  return unavailable && !switchingAccount && !removePending;
}

interface ProfileEditDialogProps {
  readonly state: ProviderCliState;
  readonly profileRecordsEnvironmentId?: string;
  /** The account this edit was opened on, for the edit's whole life. */
  readonly profile: ProviderProfile;
  readonly profiles: readonly ProviderProfile[];
  readonly canOauth: boolean;
  /** Why `canOauth` is false, shown on the Switch account control. */
  readonly oauthUnavailableHint: string | null;
  readonly startInReauth: boolean;
  readonly isLocalHost: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly remainingProfilesAfterRemoval: ReadonlyArray<ProviderProfile>;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly profileEnablementAvailable: boolean;
  readonly profileEnablementPending: (profileId: string | null) => boolean;
  readonly onSetProfileEnabled: (
    profileId: string | null,
    enabled: boolean,
  ) => void;
}

/** One editor: a Save that renames and recolours edits the colour over its own rename. */
export function ProfileEditDialog(props: ProfileEditDialogProps): ReactNode {
  return (
    <SettingsSaveEditorProvider>
      <ProfileEditDialogContent {...props} />
    </SettingsSaveEditorProvider>
  );
}

function ProfileEditDialogContent(props: ProfileEditDialogProps): ReactNode {
  const providerId = props.state.providerId;
  const [signInSettled, setSignInSettled] = useState(false);
  const signInOutcomes = useReauthSignInOutcomes(
    { providerId, profile: props.profile },
    () => props.onOpenChange(false),
    props.onSelectedProfileIdChange,
    setSignInSettled,
  );
  const providersList = useProvidersList({
    enabled: false,
    subscribed: false,
  }).data;
  const recordAccount = profileUsesRecord(props.profile);
  const environmentName = useProfileEnvironmentName(
    props.profile,
    providersList,
  );
  const localRemoveProfile = useRemoveProviderProfile();
  const recordRemoveProfile = useProfileRecordPersonAction(
    "remove",
    props.profileRecordsEnvironmentId,
  );
  const removeProfile = recordAccount
    ? recordRemoveProfile
    : localRemoveProfile;
  const hostClient = useHostClient();
  const openSwitchFlow = useProviderProfileAddFlowStore(
    (state) => state.openForSwitch,
  );
  const startSwitch = (): void => {
    if (signInOutcomes === null) {
      setSwitchingAccount(true);
      return;
    }
    const hostId = hostClient.getActiveHostId();
    if (hostId === null) return;
    props.onOpenChange(false);
    openSwitchFlow(
      providerIdToGuiHarnessId(providerId),
      hostId,
      props.profile.profileId,
      props.onSelectedProfileIdChange,
    );
  };
  const renameProfile = useProfileRename(
    providerId,
    props.profile,
    props.profileRecordsEnvironmentId,
  );
  const recolorProfile = useAccountProfileRecolorForClient(
    hostClient,
    providerId,
    props.profile,
    props.profileRecordsEnvironmentId,
  );
  const recolorPress = useSaveRecolorPress();
  const [switchingAccountOverride, setSwitchingAccount] = useState<
    boolean | null
  >(null);
  const switchingAccount = switchingAccountOverride ?? props.startInReauth;
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  // Held here, not inside `ProfileApiKeyForm` - see that component's note.
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [labelOverride, setLabel] = useState<string | null>(null);
  const [committedLabelOverride, setCommittedLabel] = useState<string | null>(
    null,
  );
  const displayLabel = profileDisplayLabel(props.profile);
  const label = labelOverride ?? displayLabel;
  const committedLabel = committedLabelOverride ?? displayLabel;
  const [accentColorOverride, setAccentColor] = useState<
    ProviderProfileAccentColor | null | undefined
  >(undefined);
  const [committedAccentColorOverride, setCommittedAccentColor] = useState<
    ProviderProfileAccentColor | null | undefined
  >(undefined);
  const accentColor =
    accentColorOverride === undefined
      ? props.profile.accentColor
      : accentColorOverride;
  const committedAccentColor =
    committedAccentColorOverride === undefined
      ? props.profile.accentColor
      : committedAccentColorOverride;
  const enteredLabel = label.trim();
  const trimmedLabel = profileDisplayLabel({
    kind: props.profile.kind,
    label: enteredLabel,
  });
  const savePending = renameProfile.isPending || recolorProfile.isPending;
  const changed =
    trimmedLabel !== committedLabel || accentColor !== committedAccentColor;
  const invalid = trimmedLabel.length === 0;
  const removePresentation = PROFILE_REMOVE_PRESENTATION[props.profile.kind];
  const removeDisabledReason = removePresentation.disabledReason;
  const dialogCopy = profileEditDialogCopy(
    props.profile,
    props.startInReauth,
    signInOutcomes !== null,
  );
  const eligibilityDisabledReason = profileEligibilityToggleDisabledReason(
    props.state.enabled,
    PROVIDER_DISPLAY_NAMES[providerId],
    props.profile,
    props.profiles,
  );
  const enablementPending = props.profileEnablementPending(
    profileCommitId(props.profile),
  );
  const apiKeyFormState = profileApiKeyFormState(
    props.profile,
    switchingAccount,
  );

  const commitProfile = (onSuccess: () => void): void => {
    if (savePending || invalid) return;
    // One press for the whole Save. Its recolour after a rename starts only
    // while the Save's sign-in is current, and takes its own press in that
    // same tick, so both legs go on the Save's sign-in, recorded or not.
    const mayRecolor = recolorPress.begin();
    const recolorIfNeeded = (): void => {
      if (accentColor === null || accentColor === committedAccentColor) {
        onSuccess();
        return;
      }
      if (!mayRecolor()) return;
      recolorProfile.mutate(
        {
          providerId,
          profileId: props.profile.profileId,
          accentColor,
          enabled: props.profile.enabled,
          environmentProfileId: props.profile.environmentProfileId ?? null,
        },
        {
          onSuccess: () => {
            setCommittedAccentColor(accentColor);
            onSuccess();
          },
        },
      );
    };
    if (trimmedLabel !== committedLabel) {
      renameProfile.rename(providerId, trimmedLabel, (renamed) => {
        setCommittedLabel(renamed);
        if (enteredLabel !== trimmedLabel)
          setLabel((current) => (current === label ? renamed : current));
        recolorIfNeeded();
      });
      return;
    }
    recolorIfNeeded();
  };

  const closeAfterSignIn = (): void => props.onOpenChange(false);
  const finishSignIn = (signedIn: ProviderProfile): void => {
    closeAfterSignIn();
    toast.success(signedInMessage(signedIn));
  };
  const requestRemove = (): void => {
    props.onOpenChange(false);
    setConfirmRemoveOpen(true);
  };
  const confirmRemove = (): void => {
    removeProfile.mutate(
      { providerId, profileId: props.profile.profileId },
      {
        onSuccess: () => {
          setConfirmRemoveOpen(false);
          const nextProfile = props.remainingProfilesAfterRemoval.at(0);
          props.onSelectedProfileIdChange(
            nextProfile === undefined ? null : profileCommitId(nextProfile),
          );
        },
      },
    );
  };

  const profilePin = resolveProfilePin(
    props.profiles,
    removedProfilesForProvider(providersList, providerId),
    profileCommitId(props.profile),
  );
  const profileUnavailable = profilePin.kind !== "row";
  // A sign-in already running stays on its account and settles there.
  if (
    showUnavailableProfile(
      profileUnavailable,
      switchingAccount,
      removeProfile.isPending,
    )
  ) {
    return (
      <UnavailableProfileDialog
        profile={props.profile}
        removed={profilePin.kind === "removed"}
        open={props.open || confirmRemoveOpen}
        onOpenChange={(open) => {
          setConfirmRemoveOpen(false);
          props.onOpenChange(open);
        }}
      />
    );
  }

  return (
    <ProfileEditDialogPresentation
      profile={props.profile}
      profiles={props.profiles}
      title={dialogCopy.title}
      description={dialogCopy.description}
      open={props.open}
      onOpenChange={props.onOpenChange}
      switchingAccount={switchingAccount}
      signInSettled={signInSettled}
      label={label}
      onLabelChange={setLabel}
      accentColor={accentColor}
      onSelectColor={setAccentColor}
      savePending={savePending}
      changed={changed}
      invalid={invalid}
      onSave={() => commitProfile(() => props.onOpenChange(false))}
      footerAction={
        <ProfileSignOutAction
          providerId={providerId}
          profile={props.profile}
          environmentName={environmentName}
          profileRecordsEnvironmentId={props.profileRecordsEnvironmentId}
          recordAccount={recordAccount}
          disabled={savePending}
          onSignedOut={() => props.onOpenChange(false)}
        />
      }
      removePending={removeProfile.isPending}
      removeDisabledReason={removeDisabledReason}
      removeAriaLabel={removePresentation.ariaLabel}
      onRequestRemove={requestRemove}
      confirmRemoveOpen={confirmRemoveOpen}
      onConfirmRemoveOpenChange={setConfirmRemoveOpen}
      removeDescription={`Agents that ran on ${profileDisplayLabel(props.profile)} will show it as removed. Running sessions on this profile must be stopped first.`}
      removeConfirmation={
        recordAccount ? (
          <ProfilePersonActionConfirmation
            action="remove"
            profileName={profileDisplayLabel(props.profile)}
            environmentName={environmentName}
            open={confirmRemoveOpen}
            onOpenChange={setConfirmRemoveOpen}
            isPending={removeProfile.isPending}
            blockedReason={null}
            onConfirm={confirmRemove}
          />
        ) : null
      }
      onConfirmRemove={confirmRemove}
    >
      <ProfileEligibilityEditor
        profile={props.profile}
        available={
          props.profileEnablementAvailable ? !profileUnavailable : false
        }
        pending={enablementPending}
        disabledReason={eligibilityDisabledReason}
        onSetEnabled={(enabled) =>
          props.onSetProfileEnabled(profileCommitId(props.profile), enabled)
        }
      />

      {apiKeyFormState === null ? null : (
        <ProfileApiKeyForm
          providerId={providerId}
          profile={props.profile}
          apiKey={apiKeyFormState}
          disabled={savePending}
          draft={apiKeyDraft}
          onDraftChange={setApiKeyDraft}
        />
      )}

      <ProfileEditAccountSection
        recordEnvironmentId={
          recordAccount ? (props.profileRecordsEnvironmentId ?? null) : null
        }
        providerId={providerId}
        state={props.state}
        profile={props.profile}
        switchingAccount={switchingAccount}
        startInReauth={props.startInReauth}
        isLocalHost={props.isLocalHost}
        canOauth={props.canOauth}
        oauthUnavailableHint={props.oauthUnavailableHint}
        savePending={savePending}
        invalid={invalid}
        offersSignIns={signInOutcomes !== null}
        onStartSwitchingAccount={startSwitch}
        onCancelSwitchingAccount={() => setSwitchingAccount(false)}
        onCloseAfterSignIn={closeAfterSignIn}
        onFinishSignIn={finishSignIn}
        signInOutcomes={signInOutcomes}
      />

      <ProfileEditErrors
        renameError={reportedSaveFailure(
          renameProfile.error,
          "Couldn't rename profile.",
        )}
        recolorError={reportedSaveFailure(
          recolorProfile.error,
          "Couldn't recolor profile.",
        )}
        recolorNotSent={reportedSaveFailure(
          recolorPress.notSent,
          "Couldn't recolor profile.",
        )}
        removeError={reportedSaveFailure(
          removeProfile.error,
          "Couldn't remove profile.",
        )}
      />
    </ProfileEditDialogPresentation>
  );
}

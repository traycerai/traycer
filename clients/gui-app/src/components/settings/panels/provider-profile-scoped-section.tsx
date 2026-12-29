import { localSignInOnComputer } from "@traycer/protocol/host/agent/gui/profile-label";
import { useEffect, useState, type ReactNode } from "react";

import { AlertTriangle, Eye, EyeOff, LogIn, Plus } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import {
  ProfileDropdown,
  type ProfileDropdownShortcutHint,
} from "@/components/providers/profile-dropdown";
import { cn } from "@/lib/utils";
import { profileControlsHold } from "./provider-profile-controls-hold";
import { ProviderOnHostOnlyLine } from "./provider-on-host-only-line";
import { EmbeddedProviderRateLimitForProvider } from "./provider-rate-limit-section";
import { ProfileSummaryActions } from "./profile-summary-actions";
import { ProfileEditDialog } from "./provider-profile-edit-dialog";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { FailedProviderProfileAttempt } from "./add-provider-profile-dialog";
import {
  duplicateProfileLabel,
  listOffersSignIns,
  profileAuthStatusText,
  profileEligibilityToggleDisabledReason,
  profileInventorySummary,
  profileInventoryAttributes,
  profileCommitId,
  profileDisplayLabel,
  profileOtherNames,
  profileSignInReconnects,
  profileSignInWithheld,
  profileTerminalAccountLine,
  removedProfilesForProvider,
  resolveProfilePin,
  type ProfilePinResolution,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { ProfileOtherNames } from "./provider-profile-other-names";
import { SIGN_IN_TO_USE_EVERYWHERE_TEXT } from "@/components/providers/profile-sync-copy";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";
import {
  isRateLimitProfileFetchEligible,
  resolveRateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";

// Stable module-level reference (not a fresh closure per render) - Settings
// has no picker leader scope, so every row opts out of the shortcut hint.
function noProfileShortcutHint(): ProfileDropdownShortcutHint | null {
  return null;
}

function profileRateLimitFetchEligible(
  state: ProviderCliState,
  profile: ProviderProfile,
): boolean {
  return isRateLimitProfileFetchEligible(
    resolveRateLimitFetchEligibility(state),
    profile,
  );
}

/** What this computer's own row offers, on a host that reports its sign-in. */
export interface LocalSignInStart {
  /** Signed out, with no other account to run on. */
  readonly needed: boolean;
  /** Null while the computer cannot start one. */
  readonly start: (() => void) | null;
}

interface ProviderProfileScopedSectionProps {
  readonly state: ProviderCliState;
  readonly profileRecordsEnvironmentId?: string;
  readonly hostId: string | null;
  /** The selected host is this machine - the reauth waiting step auto-opens
   *  only when it is not, or when the child printed a device code. */
  readonly isSelectedHostLocal: boolean;
  readonly canAddProfile: boolean;
  readonly onOpenCliSettings: () => void;
  readonly startInReauth: boolean;
  readonly onInitialSignInOpened?: () => void;
  readonly failedAttempt: FailedProviderProfileAttempt | null;
  readonly onAddProfile: () => void;
  readonly onDismissFailedAttempt: () => void;
  /** Which profile this section is inspecting - local UI state owned by
   *  `ProviderDetail` (never the composer's committed profile or last-used
   *  memory). Controlled so `ProviderDetail` can jump it to a newly created
   *  profile via `AddProviderProfileDialog`'s `onProfileCreated`. */
  readonly selectedProfileId: string | null;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly profileEnablementAvailable: boolean;
  /** Omitted for a host that reports its own sign-in only as a profile. */
  readonly localSignIn?: LocalSignInStart;
  readonly profileEnablementPending: (profileId: string | null) => boolean;
  readonly onSetProfileEnabled: (
    profileId: string | null,
    enabled: boolean,
  ) => void;
}

/**
 * A pin reaches the selection only through a focus intent.
 */
function settingsProfileSelection(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  selectedProfileId: string | null,
): { readonly pin: ProfilePinResolution; readonly profile: ProviderProfile } {
  const pin = resolveProfilePin(profiles, removedProfiles, selectedProfileId);
  if (pin.kind === "terminal") {
    const matched = profiles.find(
      (profile) => profile.terminalOnThisComputer === true,
    );
    if (matched !== undefined)
      return { pin: { kind: "row", profile: matched }, profile: matched };
  }
  return pin.kind === "row"
    ? { pin, profile: pin.profile }
    : { pin: { kind: "unknown" }, profile: profiles[0] };
}

function currentProfileSelection(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  selectedProfileId: string | null,
  edit: ProfileEditSession | null,
): {
  readonly pin: ProfilePinResolution;
  readonly profile: ProviderProfile;
} | null {
  if (profiles.length > 0)
    return settingsProfileSelection(
      profiles,
      removedProfiles,
      selectedProfileId,
    );
  // Keep an open editor attached to its profile while removal settles.
  return edit === null
    ? null
    : { pin: { kind: "unknown" }, profile: edit.opened };
}

/**
 * One open of the profile dialog, on the row the section showed when it
 * opened. A list that drops that row never hands the dialog another one.
 */
interface ProfileEditSession {
  readonly id: number;
  readonly intent: "manage" | "sign-in";
  readonly open: boolean;
  readonly opened: ProviderProfile;
}

function useProfileEditSession(input: {
  readonly startInReauth: boolean;
  readonly profiles: readonly ProviderProfile[];
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly selectedProfileId: string | null;
  readonly onInitialSignInOpened: (() => void) | undefined;
}) {
  const {
    startInReauth,
    profiles,
    removedProfiles,
    selectedProfileId,
    onInitialSignInOpened,
  } = input;
  const [edit, setEdit] = useState<ProfileEditSession | null>(null);
  if (startInReauth && edit === null) {
    const { pin } = settingsProfileSelection(
      profiles,
      removedProfiles,
      selectedProfileId,
    );
    if (pin.kind === "row")
      setEdit({ id: 0, intent: "sign-in", open: true, opened: pin.profile });
  }
  const openedFromFocus = edit?.id === 0;
  useEffect(() => {
    if (openedFromFocus) onInitialSignInOpened?.();
  }, [openedFromFocus, onInitialSignInOpened]);
  return { edit, setEdit };
}

/**
 * The account an edit addresses: its own row or the one row that lists its id
 * as an alias, else the row as it was opened, never another row.
 */
function editedProfile(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  opened: ProviderProfile,
): ProviderProfile {
  const pin = resolveProfilePin(
    profiles,
    removedProfiles,
    profileCommitId(opened),
  );
  return pin.kind === "row" ? pin.profile : opened;
}

/** The pin uses the same name for the local sign-in as the row. */
function labelledPin(
  pin: ProfilePinResolution,
  localSignIn: string,
): ProfilePinResolution {
  if (pin.kind !== "row" || pin.profile.kind !== "ambient") return pin;
  return { kind: "row", profile: { ...pin.profile, label: localSignIn } };
}

function ownSignInStart(
  profile: ProviderProfile,
  localSignIn: LocalSignInStart | undefined,
): LocalSignInStart | null {
  return profile.kind === "ambient" ? (localSignIn ?? null) : null;
}

/** Without the row made here for a signed-out login: no switch or edit fits it. */
function profilesTheHostLists(
  profiles: readonly ProviderProfile[],
  localSignIn: LocalSignInStart | undefined,
): readonly ProviderProfile[] {
  return localSignIn?.needed === true
    ? profiles.filter((profile) => profile.kind !== "ambient")
    : profiles;
}

/** What Sign in does for the selected profile, or null while nothing can. */
function profileSignInStart(
  profile: ProviderProfile,
  ownSignIn: LocalSignInStart | null,
  canAddProfile: boolean,
  openSignIn: () => void,
): (() => void) | null {
  if (ownSignIn?.needed === true) return ownSignIn.start;
  if (ownSignIn !== null && !profile.enabled) return null;
  return canAddProfile ? openSignIn : null;
}

/** Display the first row for an unresolved Settings focus without selecting it. */
function settingsTriggerFallback(
  pin: ProfilePinResolution,
  profiles: readonly ProviderProfile[],
): ProviderProfile | null {
  return pin.kind === "row" ? null : (profiles.at(0) ?? null);
}

function ProfileScopedSectionMessages(props: {
  readonly addProfileDisabled: boolean;
  readonly addProfileDisabledReason: string | null;
  readonly onOpenCliSettings: (() => void) | null;
  /** Retry starts the same sign-in Add profile does, so it is held with it. */
  readonly retryDisabled: boolean;
  readonly failedAttempt: FailedProviderProfileAttempt | null;
  readonly onAddProfile: () => void;
  readonly onDismissFailedAttempt: () => void;
  readonly duplicateLabel: string | null;
}): ReactNode {
  return (
    <>
      {props.addProfileDisabled ? (
        <p className="text-ui-xs text-muted-foreground">
          {props.addProfileDisabledReason}
          {props.onOpenCliSettings !== null ? (
            <>
              {" "}
              <Button
                type="button"
                variant="link"
                size="inline-xs"
                onClick={props.onOpenCliSettings}
              >
                CLI &amp; Args
              </Button>
            </>
          ) : null}
        </p>
      ) : null}
      {props.failedAttempt !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">
          <span className="min-w-0">
            {props.failedAttempt.hostSentence
              ? props.failedAttempt.message
              : `Sign-in did not finish for ${
                  PROVIDER_DISPLAY_NAMES[props.failedAttempt.providerId]
                }.`}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={props.retryDisabled}
              onClick={props.onAddProfile}
            >
              Retry
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={props.onDismissFailedAttempt}
            >
              Dismiss
            </Button>
            <ReportIssueAction
              context={createReportIssueContext({
                title: "Provider sign-in failed",
                message: "Sign-in did not finish for a provider profile.",
                code: null,
                source: "Provider sign-in",
              })}
              presentation="icon"
              className={undefined}
            />
          </div>
        </div>
      ) : null}
      {props.duplicateLabel !== null ? (
        <ProfileWarning>Same account as {props.duplicateLabel}</ProfileWarning>
      ) : null}
    </>
  );
}

/**
 * Settings > Providers profile-scoped section (multi-profile UX overhaul):
 * the old `ProviderProfilesSection` (list of rows) and the provider's
 * usage-limits card merge into one section. Any provider-reported profile
 * count above zero is headed by the same `ProfileDropdown` the picker uses,
 * even when there is only the terminal/default profile, so the page does not
 * switch visual languages after the first managed profile is added.
 * Everything below the header - the selected profile's details, usage limits,
 * and actions - is scoped to `selectedProfileId`. With zero profiles there
 * is no section; the caller keeps the plain unscoped
 * `ProviderRateLimitForProvider` mounted for that case.
 *
 * The selected profile, including the terminal login, is the released summary
 * row under the picker: identity, a status chip and a plan chip, then Sign in
 * when it is signed out and Manage profile. Details is not on this row.
 *
 * The page header's Refresh re-probes every
 * profile's sign-in, and the embedded Rate limits section carries its own
 * Refresh control for the selected profile's usage limits.
 */
export function ProviderProfileScopedSection(
  props: ProviderProfileScopedSectionProps,
): ReactNode {
  const {
    state,
    hostId,
    isSelectedHostLocal,
    canAddProfile,
    onOpenCliSettings,
    startInReauth,
    onInitialSignInOpened,
    failedAttempt,
    onAddProfile,
    onDismissFailedAttempt,
    selectedProfileId,
    onSelectedProfileIdChange,
    profileEnablementAvailable,
    profileEnablementPending,
    onSetProfileEnabled,
  } = props;
  const pick = useEnvironmentPick();
  const personalHostName = usePersonalHostName();
  // A Local row reads its own computer; Personal names the window's host.
  const hostName = pick.kind === "local" ? pick.hostName : personalHostName;
  const providersList = useProvidersList({
    enabled: true,
    subscribed: true,
  }).data;
  const profiles = state.profiles;
  const profileRecordsEnvironmentId = props.profileRecordsEnvironmentId;
  const removedProfiles = removedProfilesForProvider(
    providersList,
    state.providerId,
  );
  const { edit, setEdit } = useProfileEditSession({
    startInReauth,
    profiles,
    removedProfiles,
    selectedProfileId,
    onInitialSignInOpened,
  });
  const offersSignIns =
    state.providerId !== "kiro" && listOffersSignIns(providersList);

  const selection = currentProfileSelection(
    profiles,
    removedProfiles,
    selectedProfileId,
    edit,
  );
  if (selection === null) return null;
  const selectedProfile = selection.profile;
  const providerLabel = PROVIDER_DISPLAY_NAMES[state.providerId];
  const addProfileDisabled = !canAddProfile;
  const { signInUnavailableHint, cliSetupNeeded, managementHeldReason } =
    profileControlsHold(state, isSelectedHostLocal);
  // `TooltipWrapper` degrades to a passthrough Slot for both `null` and
  // `undefined` labels; `null` here is just the plainer of the two spellings.
  const addProfileDisabledReason = addProfileDisabled
    ? signInUnavailableHint
    : null;
  const duplicateLabel = duplicateProfileLabel(selectedProfile, profiles);
  const localSignInName = localSignInOnComputer(hostName);
  // The dropdown names the terminal login the way its row does.
  const labelledProfiles = profiles.map((profile) =>
    profile.kind === "ambient"
      ? { ...profile, label: localSignInName }
      : profile,
  );

  const listedProfiles = profilesTheHostLists(profiles, props.localSignIn);

  const openEdit = (intent: ProfileEditSession["intent"]): void => {
    setEdit((current) => ({
      id: (current?.id ?? 0) + 1,
      intent,
      open: true,
      opened: selectedProfile,
    }));
  };
  const ownSignIn = ownSignInStart(selectedProfile, props.localSignIn);
  const startSignIn = profileSignInStart(
    selectedProfile,
    ownSignIn,
    canAddProfile,
    () => openEdit("sign-in"),
  );
  const setEditOpen = (open: boolean): void => {
    setEdit((current) => (current === null ? null : { ...current, open }));
  };
  const edited =
    edit === null
      ? null
      : {
          session: edit,
          profile: editedProfile(listedProfiles, removedProfiles, edit.opened),
        };

  return (
    <section
      className="flex flex-col gap-3"
      data-settings-provider-id={state.providerId}
      {...profileInventoryAttributes(selectedProfile)}
    >
      {profiles.length === 0 ? null : (
        <div className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-ui-sm font-medium text-foreground">
              Profiles
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <TooltipWrapper
                label={addProfileDisabledReason}
                side="top"
                sideOffset={6}
                align="start"
              >
                {/* Span between the tooltip and the button because a `disabled`
                  button emits no pointer events for Radix to hover-detect -
                  and the reason it is disabled is exactly what this says. */}
                <span className="inline-flex">
                  <Button
                    type="button"
                    size="sm"
                    className="shrink-0"
                    disabled={addProfileDisabled}
                    onClick={onAddProfile}
                  >
                    <Plus className="size-3.5" />
                    Add a profile
                  </Button>
                </span>
              </TooltipWrapper>
            </div>
          </div>
          <ProfileDropdown
            unresolvedTriggerProfile={settingsTriggerFallback(
              selection.pin,
              labelledProfiles,
            )}
            providerLabel={providerLabel}
            profiles={labelledProfiles}
            pin={labelledPin(selection.pin, localSignInName)}
            onSelectProfile={onSelectedProfileIdChange}
            onCreateProfile={onAddProfile}
            createProfileDisabled={addProfileDisabled}
            createProfileDisabledReason={addProfileDisabledReason ?? undefined}
            // ⌘⇧-digit isn't wired to Settings - no picker leader scope here.
            shortcutHintForIndex={noProfileShortcutHint}
            contentContainer={null}
            onCloseAutoFocus={null}
            usagePresentation={null}
            profileEnablementPending={profileEnablementPending}
            eligibilityControls={
              profileEnablementAvailable
                ? {
                    offered: (profile) =>
                      listedProfiles.some(
                        (listed) => listed.profileId === profile.profileId,
                      ),
                    pending: profileEnablementPending,
                    disabledReason: (profile) =>
                      profileEligibilityToggleDisabledReason(
                        state.enabled,
                        providerLabel,
                        profile,
                        listedProfiles,
                      ),
                    onSetEnabled: onSetProfileEnabled,
                  }
                : null
            }
            admissionByProfileId={null}
            showTerminalBadge={false}
            terminalComputerName={hostName}
            offersSignIns={offersSignIns}
          />
          <ProviderOnHostOnlyLine
            providerId={state.providerId}
            profileId={selectedProfile.profileId}
          />
          <SelectedProfileRow
            state={state}
            profile={selectedProfile}
            computerName={hostName}
            offersSignIns={offersSignIns}
            ownSignIn={ownSignIn}
            canAddProfile={canAddProfile}
            signInUnavailableHint={signInUnavailableHint}
            managementHeldReason={managementHeldReason}
            onSignIn={startSignIn}
            onAddProfile={onAddProfile}
            onManage={() => openEdit("manage")}
          />
          {profileOtherNames(selectedProfile).length > 0 ? (
            <ProfileOtherNames
              hostId={hostId}
              providerId={state.providerId}
              profile={selectedProfile}
            />
          ) : null}

          <ProfileScopedSectionMessages
            addProfileDisabled={addProfileDisabled}
            addProfileDisabledReason={addProfileDisabledReason}
            onOpenCliSettings={cliSetupNeeded ? onOpenCliSettings : null}
            retryDisabled={addProfileDisabled}
            failedAttempt={failedAttempt}
            onAddProfile={onAddProfile}
            onDismissFailedAttempt={onDismissFailedAttempt}
            duplicateLabel={duplicateLabel}
          />

          <SelectedProfileUsage
            state={state}
            profile={selectedProfile}
            held={managementHeldReason !== null}
            onSignIn={startSignIn}
          />
        </div>
      )}

      {edited === null ? null : (
        <ProfileEditDialog
          key={`${hostId}:${profileRecordsEnvironmentId}:${state.providerId}:${edited.session.id}`}
          state={state}
          profileRecordsEnvironmentId={profileRecordsEnvironmentId}
          profile={edited.profile}
          profiles={listedProfiles}
          canOauth={canAddProfile}
          oauthUnavailableHint={signInUnavailableHint}
          startInReauth={edited.session.intent === "sign-in"}
          isLocalHost={isSelectedHostLocal}
          open={edited.session.open}
          onOpenChange={setEditOpen}
          remainingProfilesAfterRemoval={listedProfiles.filter(
            (candidate) => candidate.profileId !== edited.profile.profileId,
          )}
          onSelectedProfileIdChange={onSelectedProfileIdChange}
          profileEnablementAvailable={profileEnablementAvailable}
          profileEnablementPending={profileEnablementPending}
          onSetProfileEnabled={onSetProfileEnabled}
        />
      )}
    </section>
  );
}

/** The selected profile's usage, held with the other profile controls. */
function SelectedProfileUsage(props: {
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly held: boolean;
  readonly onSignIn: (() => void) | null;
}): ReactNode {
  return (
    <div
      className={cn(
        "flex flex-col",
        props.held && "pointer-events-none opacity-50",
      )}
      {...(props.held ? { inert: true } : {})}
    >
      <EmbeddedProviderRateLimitForProvider
        providerId={props.state.providerId}
        onSignIn={profileSignInWithheld(props.profile) ? null : props.onSignIn}
        profileId={profileCommitId(props.profile)}
        usageUpdatedAt={props.profile.usageUpdatedAt}
        canResetCredit
        manualRefresh={false}
        fetchEligible={profileRateLimitFetchEligible(
          props.state,
          props.profile,
        )}
      />
    </div>
  );
}

/**
 * The selected profile's row under the dropdown. Identity, status and plan
 * wrap with Sign in and Manage profile. The terminal login uses this same
 * row. Details is not on this row.
 *
 * On a computer that offers sign-ins by itself, the Terminal login's own row
 * (one the environment does not have yet) carries `Sign in to use everywhere`
 * in place of Sign in: it opens the same sign-in Add a profile does, and the
 * tool's own login is never touched from here.
 *
 * On a computer that starts its own sign-in, that row carries Sign in while it
 * is signed out, with nothing to manage until then.
 */
function SelectedProfileRow(props: {
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly computerName: string | null;
  readonly offersSignIns: boolean;
  readonly ownSignIn: LocalSignInStart | null;
  readonly canAddProfile: boolean;
  readonly signInUnavailableHint: string | null;
  readonly managementHeldReason: string | null;
  readonly onSignIn: (() => void) | null;
  readonly onAddProfile: () => void;
  readonly onManage: () => void;
}): ReactNode {
  const { profile, managementHeldReason, ownSignIn } = props;
  const signInEverywhere =
    props.offersSignIns && profile.kind === "ambient" && ownSignIn === null;
  const offersSignIn =
    ownSignIn?.needed ??
    (!signInEverywhere && profileOffersSignIn(props.state, profile));
  return (
    <ProfileSummaryActions
      onManage={ownSignIn?.needed === true ? null : props.onManage}
      managementHeldReason={managementHeldReason}
      manageHint="Change the profile name and accent color, sign in again, or remove this profile."
    >
      <ProfileSummary
        key={profile.profileId}
        state={props.state}
        profile={profile}
        computerName={props.computerName}
        offersSignIns={props.offersSignIns}
      />
      {signInEverywhere ? (
        <TooltipWrapper
          label={props.canAddProfile ? null : props.signInUnavailableHint}
          side="top"
          sideOffset={6}
          align="start"
        >
          <span className="inline-flex">
            <Button
              type="button"
              size="xs"
              variant="secondary"
              className="shrink-0"
              disabled={!props.canAddProfile}
              onClick={props.onAddProfile}
            >
              <LogIn data-icon="inline-start" />
              {SIGN_IN_TO_USE_EVERYWHERE_TEXT}
            </Button>
          </span>
        </TooltipWrapper>
      ) : null}
      {offersSignIn ? (
        <TooltipWrapper
          label={props.onSignIn === null ? props.signInUnavailableHint : null}
          side="top"
          sideOffset={6}
          align="start"
        >
          <span className="inline-flex">
            <Button
              type="button"
              size="xs"
              variant="secondary"
              className="shrink-0"
              disabled={props.onSignIn === null}
              onClick={props.onSignIn ?? undefined}
            >
              <LogIn data-icon="inline-start" />
              Sign in
            </Button>
          </span>
        </TooltipWrapper>
      ) : null}
    </ProfileSummaryActions>
  );
}

function profileOffersSignIn(
  state: ProviderCliState,
  profile: ProviderProfile,
): boolean {
  if (profileSignInWithheld(profile)) return false;
  return (
    profileSignInReconnects(profile) || profileReadsSignedOut(state, profile)
  );
}

/**
 * An ambient row can lag an `unauthenticated` stamped on the provider itself,
 * so its badge reads the same reconciled signed-out the rail word reads.
 * Sign in uses that same reading. A row that is itself unauthenticated is
 * signed out either way.
 */
function profileReadsSignedOut(
  state: ProviderCliState,
  profile: ProviderProfile,
): boolean {
  return (
    profile.auth.status === "unauthenticated" ||
    (profile.kind === "ambient" && isProviderAmbientSignedOut(state))
  );
}

/** Keeps the address redacted until this profile's reveal control is used. */
export function ProfileIdentity({
  profile,
}: {
  readonly profile: ProviderProfile;
}): ReactNode {
  const [emailRevealed, setEmailRevealed] = useState(false);
  const email = profile.identity?.email ?? null;
  let emailText = profile.auth.label ?? "Email unavailable";
  if (email !== null) {
    emailText = emailRevealed ? email : redactEmail(email);
  }
  return (
    <div className="flex min-w-0 flex-auto items-center gap-1">
      <TooltipWrapper
        label={emailRevealed ? email : null}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <span className="min-w-0 truncate">{emailText}</span>
      </TooltipWrapper>
      {email !== null ? (
        <button
          type="button"
          aria-label={
            emailRevealed
              ? `Hide email for ${profileDisplayLabel(profile)}`
              : `Reveal email for ${profileDisplayLabel(profile)}`
          }
          className="shrink-0 rounded p-0.5 text-current opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          onClick={() => setEmailRevealed(!emailRevealed)}
        >
          {emailRevealed ? (
            <EyeOff className="size-3" />
          ) : (
            <Eye className="size-3" />
          )}
        </button>
      ) : null}
    </div>
  );
}

function ProfileSummary({
  state,
  profile,
  computerName,
  offersSignIns,
}: {
  readonly state: ProviderCliState;
  readonly profile: ProviderProfile;
  readonly computerName: string | null;
  readonly offersSignIns: boolean;
}): ReactNode {
  const tier = profile.identity?.tier;
  const planText =
    tier === null || tier === undefined || tier.length === 0 ? null : tier;
  const inventory = profileInventorySummary(
    profile,
    offersSignIns,
    profileReadsSignedOut(state, profile)
      ? "Signed out"
      : profileAuthStatusText(profile),
  );
  const terminalLine = profileTerminalAccountLine(profile, computerName);

  return (
    <div className="flex min-w-0 flex-auto flex-col gap-1 text-ui-xs text-muted-foreground">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {/* The email (and its reveal toggle) is the one shrinkable item; the
          badges are whole-or-nothing chips. `flex-auto`, not `flex-1`: the
          wrap threshold is computed from each unit's flex BASIS, and `flex-1`
          zeroes it - a zero-basis email reserves no width during line
          collection, so the fixed chips would stay on the line and still
          paint over the toggle. With its content as its basis the email
          claims its width first, whole chips move down when the line cannot
          hold everything, and the email truncates only once it has a line
          largely to itself. */}
        <ProfileIdentity profile={profile} />
        <Badge variant="outline" size="xs" wrap className="shrink-0">
          {inventory.badge}
        </Badge>
        <ProfilePlanBadge tier={planText} />
      </div>
      <div>
        {terminalLine === null ? null : (
          <p className="min-w-0 whitespace-normal break-words">
            {terminalLine}
          </p>
        )}
        {profile.presence?.kind === "placeholder-only" ? (
          <p className="min-w-0 whitespace-normal break-words">
            Used from the environment. Nothing is kept on this sandbox.
          </p>
        ) : null}
        {inventory.detail === null ? null : (
          <p className="min-w-0 whitespace-normal break-words">
            {inventory.detail}
          </p>
        )}
      </div>
    </div>
  );
}

export function ProfilePlanBadge(props: {
  readonly tier: string | null;
}): ReactNode {
  const { tier } = props;
  if (tier === null || tier.length === 0) return null;
  return (
    <TooltipWrapper label={tier} side="top" sideOffset={undefined} align="end">
      <Badge
        variant="outline"
        size="xs"
        className="max-w-[min(28vw,14rem)] shrink-0"
      >
        <span className="truncate">{tier}</span>
      </Badge>
    </TooltipWrapper>
  );
}

function ProfileWarning({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2.5 py-2 text-ui-xs text-destructive">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}

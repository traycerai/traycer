import { ProfilePickerList } from "@/components/providers/profile-picker-list";
import { ProfileUsageSignInMenuItem } from "@/components/providers/profile-usage-sign-in-menu-item";
import { CheckIcon, ChevronDown, LogIn, Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  LOCAL_SIGN_IN_LABEL,
  localSignInOnComputer,
} from "@traycer/protocol/host/agent/gui/profile-label";
import { Kbd } from "@/components/ui/kbd";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { AccentDot } from "@/components/providers/accent-dot";
import {
  eligibleProfilesForShortcut,
  PROFILE_DISABLED_HINT,
  profileCommitId,
  profileDisplayLabel,
  profileEnablementTooltipText,
  profileAuthStatusText,
  profileRowStatusSuffix,
  profileOtherNames,
  profilePickerSection,
  profileTerminalAccountLine,
  type ProfilePinResolution,
  type ProfileRowAdmission,
} from "@/components/providers/provider-profile-model";
import { ProfileOtherNameChips } from "@/components/providers/profile-other-name-chips";
import {
  otherNamesAccessibleText,
  unlistedProfilePinText,
} from "@/components/providers/profile-sync-copy";
import {
  profileUsageAccessibleStatus,
  type ProfileDropdownUsageEntry,
  type ProfileDropdownUsagePresentation,
} from "@/components/providers/profile-dropdown-usage";
import { ProfileUsageSidecar } from "@/components/providers/profile-usage-sidecar";
import { isProfileUsageSidecarTarget } from "@/components/providers/profile-usage-sidecar-target";
import { ProfileUsageCompactMeter } from "@/components/providers/profile-usage-compact-meter";
import { cn } from "@/lib/utils";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import {
  Fragment,
  useCallback,
  useId,
  useImperativeHandle,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

const PROFILE_DROPDOWN_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "Home",
  "End",
  "Enter",
  "Escape",
]);

const NO_PROFILE_ENABLEMENT_PENDING = (): boolean => false;

function resolveShortcutProfiles(
  profiles: readonly ProviderProfile[],
  profileEnablementPending: ProfileDropdownProps["profileEnablementPending"],
  eligibilityControls: ProfileDropdownEligibilityControls | null,
): ProviderProfile[] {
  return eligibleProfilesForShortcut(
    profiles,
    profileEnablementPending ??
      eligibilityControls?.pending ??
      NO_PROFILE_ENABLEMENT_PENDING,
  );
}

/** A row's ⌘⇧-digit shortcut hint - `digit` drives the row's test id,
 *  `label` is the displayed chord text. Keeping both explicit (rather than
 *  deriving the digit from `label`) keeps this component free of any
 *  keybinding-formatting knowledge. */
export interface ProfileDropdownShortcutHint {
  readonly digit: string;
  readonly label: string;
}

export interface ProfileDropdownEligibilityControls {
  /** Whether this profile has a switch at all. */
  readonly offered: (profile: ProviderProfile) => boolean;
  readonly pending: (profileId: string | null) => boolean;
  readonly disabledReason: (profile: ProviderProfile) => string | null;
  readonly onSetEnabled:
    | ((profileId: string | null, enabled: boolean) => void)
    | null;
}

interface ProfileDropdownProps {
  readonly providerLabel: string;
  /** Whether to draw the dropdown at all is the caller's gate (`profileDropdownShown`). */
  readonly profiles: ReadonlyArray<ProviderProfile>;
  readonly pin: ProfilePinResolution;
  /** Display-only fallback for a Settings selection whose pin has no row. */
  readonly unresolvedTriggerProfile: ProviderProfile | null;
  readonly onSelectProfile: (profileId: string | null) => void;
  readonly onCreateProfile: (() => void) | null;
  readonly createProfileDisabled: boolean;
  readonly createProfileDisabledReason: string | undefined;
  /** Per-row shortcut hint, or a function that always returns `null` to opt
   *  out entirely. The picker wrapper supplies live ⌘⇧-digit hints (it's
   *  live-dispatchable there); Settings passes an always-null function -
   *  ⌘⇧-digit isn't wired to that surface. This component renders whatever
   *  it's given and owns no keybinding-formatting policy itself. */
  readonly shortcutHintForIndex: (
    index: number,
  ) => ProfileDropdownShortcutHint | null;
  readonly profileEnablementPending:
    | ((profileId: string | null) => boolean)
    | null;
  /** Portal target for nested surfaces. The model picker passes its popover
   *  node so dropdown outside-click handling does not dismiss the whole picker;
   *  Settings passes null to keep the default document-level portal. */
  readonly contentContainer: HTMLElement | null;
  /** Non-null overrides Radix's default close-focus-return-to-trigger, e.g. so
   *  the picker can send focus back to its search input instead. Null keeps
   *  the default (Settings has no outer surface to defer to). */
  readonly onCloseAutoFocus: (() => void) | null;
  /** Picker-only cached usage presentation. Settings passes `null`, which
   *  preserves the identity-only rows and mounts no usage observers/sidecar. */
  readonly usagePresentation: ProfileDropdownUsagePresentation | null;
  /** Settings passes controls and may select disabled rows for maintenance.
   *  Run-target pickers pass null, so disabled rows remain unselectable. */
  readonly eligibilityControls: ProfileDropdownEligibilityControls | null;
  /** Per-row admission override keyed by `profileCommitId`. `null`
   *  overrides no row. */
  readonly admissionByProfileId: ReadonlyMap<
    string | null,
    ProfileRowAdmission
  > | null;
  /** Settings includes the computer in the local sign-in's row label. */
  readonly showTerminalBadge: boolean;
  readonly terminalComputerName: string | null;
  /** The answering host's `providers.list` `offersSignIns`, which names where
   *  a row with no home is missing. Team records carry no presence, so the
   *  Team sections pass `false`. */
  readonly offersSignIns: boolean;
  readonly accountDetails?: ReadonlyMap<string, string>;
  readonly localSignIns?: ReactNode;
}

export function ProfileDropdown(props: ProfileDropdownProps) {
  return <ProfileDropdownView props={props} picker={null} />;
}

/** Opens the dropdown from outside it, as a press on its trigger does. */
export interface ProfileDropdownOpenHandle {
  readonly open: () => void;
}

interface PickerControls {
  readonly openHandle: Ref<ProfileDropdownOpenHandle>;
  readonly onManageProfiles: () => void;
  /** Starts a sign-in of one listed account; null offers none. */
  readonly onSignInProfile: ((profileId: string | null) => void) | null;
}

export function ProfileDropdownWithOpenHandle({
  openHandle,
  onManageProfiles,
  onSignInProfile,
  ...props
}: ProfileDropdownProps & PickerControls) {
  return (
    <ProfileDropdownView
      props={props}
      picker={{ openHandle, onManageProfiles, onSignInProfile }}
    />
  );
}

function ProfileDropdownView({
  props,
  picker,
}: {
  readonly props: ProfileDropdownProps;
  readonly picker: PickerControls | null;
}) {
  const {
    providerLabel,
    profiles,
    pin,
    unresolvedTriggerProfile,
    onSelectProfile,
    onCreateProfile,
    createProfileDisabled,
    createProfileDisabledReason,
    shortcutHintForIndex,
    profileEnablementPending,
    contentContainer,
    onCloseAutoFocus,
    usagePresentation,
    eligibilityControls,
    admissionByProfileId,
    showTerminalBadge,
    terminalComputerName,
    offersSignIns,
    accountDetails,
    localSignIns,
  } = props;
  const rowIdPrefix = useId();
  const triggerId = `${rowIdPrefix}-trigger`;
  // A non-row pin never checks a row; Settings may still display its fallback.
  const checkedProfile = pin.kind === "row" ? pin.profile : null;
  const triggerProfile = checkedProfile ?? unresolvedTriggerProfile;
  const triggerIdentity = profileDropdownTrigger(
    pin,
    triggerProfile,
    showTerminalBadge,
    terminalComputerName,
  );
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{
    id: string | null;
    anchor: HTMLElement;
  } | null>(null);
  const onAnchorRemoved = useCallback(
    (anchor: HTMLElement) => {
      setPreview((current) => (current?.anchor === anchor ? null : current));
    },
    [setPreview],
  );
  const changeOpen = (nextOpen: boolean): void => {
    setOpen(nextOpen);
    if (!nextOpen) setPreview(null);
  };
  useImperativeHandle(picker?.openHandle ?? null, () => ({
    open: () => changeOpen(true),
  }));
  const shortcutProfiles = resolveShortcutProfiles(
    profiles,
    profileEnablementPending,
    eligibilityControls,
  );

  const rowContext: ProfileDropdownRowContext = {
    checkedProfile,
    picker,
    rowIdPrefix,
    onAnchorRemoved,
    onPreview: (id, anchor) => {
      if (usagePresentation !== null && preview?.anchor !== anchor)
        setPreview({ id, anchor });
    },
    shortcutHintForIndex,
    usagePresentation,
    admissionByProfileId,
    eligibilityControls,
    profileEnablementPending,
    onSelectProfile,
    showTerminalBadge,
    terminalComputerName,
    offersSignIns,
    accountDetails,
  };

  // The digit assignments follow the host order even when filtering or grouping.
  const shortcutIndices = new Map(
    shortcutProfiles.map((profile, index) => [profile, index]),
  );
  const renderRow = (
    profile: ProviderProfile,
    showHints: boolean,
    grouped: boolean,
  ) => (
    <Fragment key={profile.profileId}>
      <ProfileDropdownRow
        profile={profile}
        shortcutIndex={showHints ? shortcutIndices.get(profile) : undefined}
        grouped={grouped}
        context={rowContext}
      />
      <ProfileUsageSignInMenuItem
        profile={profile}
        entry={usagePresentation?.entries.get(profileCommitId(profile))}
        isHostReady={usagePresentation?.isHostReady === true}
      />
    </Fragment>
  );
  const addProfile =
    onCreateProfile === null ? null : (
      <TooltipWrapper
        label={createProfileDisabledReason}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {/* A shrink-to-fit tooltip trigger would narrow the add action. */}
        <span className="flex w-full">
          <DropdownMenuItem
            className="w-full"
            disabled={createProfileDisabled}
            onSelect={onCreateProfile}
          >
            <Plus className="size-3.5" />
            Add a profile
          </DropdownMenuItem>
        </span>
      </TooltipWrapper>
    );
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={changeOpen}>
      <div className="@container/profile relative w-full">
        <DropdownMenuTrigger asChild>
          <button
            id={triggerId}
            type="button"
            aria-label={profileTriggerAccessibleLabel(
              providerLabel,
              triggerIdentity,
              triggerProfile?.enabled ?? true,
            )}
            className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-control-border bg-transparent px-2.5 text-ui-sm text-foreground outline-none transition-colors hover:bg-input/30 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring data-open:bg-input/30 dark:bg-input/30 dark:hover:bg-input/50"
          >
            <ProfileTriggerContents
              profile={triggerProfile}
              identity={triggerIdentity}
              besideSwitch={
                triggerProfile !== null &&
                eligibilityControls?.offered(triggerProfile) === true
              }
            />
            <ChevronDown
              data-slot="profile-dropdown-chevron"
              className="size-4 shrink-0 text-muted-foreground"
            />
          </button>
        </DropdownMenuTrigger>
        <TriggerEnablementSwitch
          controls={eligibilityControls}
          profile={triggerProfile}
          selectionId={triggerId}
        />
      </div>
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        container={contentContainer}
        className={cn(
          "w-(--radix-dropdown-menu-trigger-width) max-w-[var(--spacing-safe-dvw)]",
          picker !== null && "flex flex-col overflow-hidden",
        )}
        onCloseAutoFocus={(event) => {
          if (onCloseAutoFocus === null) return;
          event.preventDefault();
          onCloseAutoFocus();
        }}
        onInteractOutside={(event) => {
          if (isProfileUsageSidecarTarget(event.target)) event.preventDefault();
        }}
        onKeyDown={(event) => {
          // Item-level navigation/selection runs before the event bubbles to
          // content. At content, Radix calls this handler before its own later
          // composed callback; stopPropagation blocks enclosing React handlers
          // without cancelling either same-target continuation.
          if (PROFILE_DROPDOWN_KEYS.has(event.key)) event.stopPropagation();
          if (
            preview === null ||
            usagePresentation === null ||
            event.key.toLowerCase() !== "r" ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          const entry = usagePresentation.entries.get(preview.id);
          if (
            entry === undefined ||
            !entry.fetchEligible ||
            entry.refreshStatus !== "idle" ||
            !usagePresentation.isHostReady
          ) {
            return;
          }
          event.preventDefault();
          void entry.refresh();
        }}
      >
        {picker === null ? (
          <>
            {profiles.map((profile) => renderRow(profile, true, false))}
            {localSignIns}
            {addProfile !== null ? (
              <>
                <DropdownMenuSeparator />
                {addProfile}
              </>
            ) : null}
          </>
        ) : (
          <ProfilePickerList
            profiles={profiles}
            selected={checkedProfile}
            renderRow={renderRow}
            addProfile={addProfile}
            hasHints={
              shortcutProfiles.length > 0 && shortcutHintForIndex(0) !== null
            }
            onManageProfiles={picker.onManageProfiles}
            clearPreview={() => setPreview(null)}
          />
        )}
      </DropdownMenuContent>
      {preview !== null && usagePresentation !== null ? (
        <ProfilePreview
          profiles={profiles}
          profileId={preview.id}
          anchor={preview.anchor}
          usage={usagePresentation}
        />
      ) : null}
    </DropdownMenu>
  );
}

function ProfilePreview(props: {
  readonly profiles: readonly ProviderProfile[];
  readonly profileId: string | null;
  readonly anchor: HTMLElement;
  readonly usage: ProfileDropdownUsagePresentation;
}) {
  const profile = props.profiles.find(
    (row) => profileCommitId(row) === props.profileId,
  );
  const entry = props.usage.entries.get(props.profileId);
  if (profile === undefined || entry === undefined) return null;
  return (
    <ProfileUsageSidecar
      anchor={props.anchor}
      profile={profile}
      entry={entry}
      isHostReady={props.usage.isHostReady}
    />
  );
}

function profileTriggerAccessibleLabel(
  providerLabel: string,
  identity: ProfileDropdownIdentity,
  enabled: boolean,
): string {
  return `${providerLabel} profile: ${accessibleProfileIdentity(identity)}${enabled ? "" : ", Disabled"}`;
}

function ProfileTriggerContents(props: {
  readonly profile: ProviderProfile | null;
  readonly identity: ProfileDropdownIdentity;
  readonly besideSwitch: boolean;
}): ReactNode {
  const { profile, identity } = props;
  if (profile === null) {
    return (
      <span className="min-w-0 flex-1 truncate text-left font-medium">
        {identity.label}
      </span>
    );
  }
  return (
    <>
      <AccentDot
        profileId={profile.profileId}
        accentColor={profile.accentColor}
        label={null}
        variant="inline"
        size="default"
        className={undefined}
      />
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2",
          props.besideSwitch && "pe-12 @md/profile:pe-34",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left font-medium">
          {identity.label}
        </span>
        <LocalSignInNote label={identity.badge} />
        {!profile.enabled ? (
          <span className="shrink-0 text-muted-foreground">Disabled</span>
        ) : null}
      </span>
    </>
  );
}

interface ProfileDropdownRowContext {
  readonly picker: PickerControls | null;
  readonly checkedProfile: ProviderProfile | null;
  readonly rowIdPrefix: string;
  readonly onAnchorRemoved: (anchor: HTMLElement) => void;
  readonly onPreview: (profileId: string | null, anchor: HTMLElement) => void;
  readonly shortcutHintForIndex: ProfileDropdownProps["shortcutHintForIndex"];
  readonly usagePresentation: ProfileDropdownUsagePresentation | null;
  readonly admissionByProfileId: ProfileDropdownProps["admissionByProfileId"];
  readonly eligibilityControls: ProfileDropdownEligibilityControls | null;
  readonly profileEnablementPending: ProfileDropdownProps["profileEnablementPending"];
  readonly onSelectProfile: ProfileDropdownProps["onSelectProfile"];
  readonly showTerminalBadge: boolean;
  readonly terminalComputerName: string | null;
  readonly accountDetails: ReadonlyMap<string, string> | undefined;
  readonly offersSignIns: boolean;
}

interface ProfileDropdownRowState {
  readonly statusSuffix: string | null;
  readonly commitId: string | null;
  readonly identity: ProfileDropdownIdentity;
  readonly shortcutHint: ProfileDropdownShortcutHint | null;
  readonly usageEntry: ProfileDropdownUsageEntry | undefined;
  readonly selected: boolean;
  readonly admission: ProfileRowAdmission | null;
  readonly rowDisabled: boolean;
  /** Why a pick of this row is refused: its admission's reason, or a disabled account's. */
  readonly refusedPickReason: string | null;
  readonly accessibleLabel: string;
  readonly terminalLine: string | null;
}

function ProfileDropdownRow(props: {
  readonly profile: ProviderProfile;
  readonly grouped: boolean;
  readonly shortcutIndex: number | undefined;
  readonly context: ProfileDropdownRowContext;
}): ReactNode {
  const commitId = profileCommitId(props.profile);
  const enablementPending =
    props.context.profileEnablementPending?.(commitId) ??
    props.context.eligibilityControls?.pending(commitId) ??
    false;
  const state = computeProfileRowState({
    profile: props.profile,
    index: props.shortcutIndex,
    checkedProfile: props.context.checkedProfile,
    shortcutHintForIndex: props.context.shortcutHintForIndex,
    usagePresentation: props.context.usagePresentation,
    admissionByProfileId: props.context.admissionByProfileId,
    showTerminalBadge: props.context.showTerminalBadge,
    terminalComputerName: props.context.terminalComputerName,
    terminalLine:
      props.context.accountDetails?.get(props.profile.profileId) ??
      profileTerminalAccountLine(
        props.profile,
        props.context.terminalComputerName,
      ),
    offersSignIns: props.context.offersSignIns,
    disabledPickRefused:
      !enablementPending &&
      profileSelectionBlocked(
        props.profile,
        props.context.eligibilityControls,
        false,
      ),
  });
  const enablementDisabledReason =
    props.context.eligibilityControls?.disabledReason(props.profile) ?? null;
  const selectionId = `${props.context.rowIdPrefix}-profile-${props.profile.profileId}`;
  const selection = (
    <ProfileSelectionControl
      profile={props.profile}
      state={state}
      selectionId={selectionId}
      grouped={props.grouped}
      enablementPending={enablementPending}
      context={props.context}
    />
  );
  return (
    <div
      role="group"
      aria-label={`${state.identity.label} profile controls`}
      className={cn(
        "group/profile-row flex w-full items-center gap-1 rounded-sm pr-1",
        !props.grouped &&
          profileRowFaded(props.profile, state, enablementPending) &&
          "opacity-60",
        // A disabled, refused or updating row is already faded by its menu item.
        props.grouped &&
          props.profile.enabled &&
          !state.rowDisabled &&
          !enablementPending &&
          "opacity-60 focus-within:opacity-100 hover:opacity-100",
      )}
    >
      {refusalTooltipRow(state, props.grouped, selection)}
      <ProfileRowSignIn
        profile={props.profile}
        grouped={props.grouped}
        commitId={state.commitId}
        label={state.identity.label}
        selectionId={selectionId}
        picker={props.context.picker}
      />
      <ProfileEnablementSwitch
        controls={props.context.eligibilityControls}
        profile={props.profile}
        commitId={state.commitId}
        label={state.identity.label}
        selectionId={selectionId}
        pending={enablementPending}
        disabledReason={enablementDisabledReason}
        className={undefined}
      />
    </div>
  );
}

/** Keys that send focus from a row's sign-in button back to the row; all but ArrowLeft then move on from it. */
const ROW_RETURN_KEYS = new Set([
  "ArrowLeft",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
]);

/** Shown while its row is hovered or focused, and always where nothing hovers. */
function ProfileRowSignIn(props: {
  readonly profile: ProviderProfile;
  readonly grouped: boolean;
  readonly commitId: string | null;
  readonly label: string;
  readonly selectionId: string;
  readonly picker: PickerControls | null;
}): ReactNode {
  const onSignInProfile = props.picker?.onSignInProfile ?? null;
  if (
    onSignInProfile === null ||
    !props.grouped ||
    profilePickerSection(props.profile) !== "Needs sign-in"
  ) {
    return null;
  }
  return (
    <TooltipWrapper
      label="Sign in"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        data-profile-sign-in=""
        aria-label={`Sign in to ${props.label}`}
        tabIndex={-1}
        className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none group-focus-within/profile-row:opacity-100 group-hover/profile-row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground pointer-coarse:size-9 pointer-coarse:opacity-100"
        onKeyDown={(event) => {
          const { key } = event;
          if (!ROW_RETURN_KEYS.has(key)) return;
          event.preventDefault();
          event.stopPropagation();
          const row = document.getElementById(props.selectionId);
          if (row === null) return;
          row.focus();
          // The menu moves between rows only from a row, so the row takes the key.
          if (key !== "ArrowLeft")
            row.dispatchEvent(
              new KeyboardEvent("keydown", { key, bubbles: true }),
            );
        }}
        onClick={() => onSignInProfile(props.commitId)}
      >
        <LogIn className="size-3.5" />
      </button>
    </TooltipWrapper>
  );
}

function ProfileSelectionControl(props: {
  readonly grouped: boolean;
  readonly profile: ProviderProfile;
  readonly state: ProfileDropdownRowState;
  readonly selectionId: string;
  readonly enablementPending: boolean;
  readonly context: ProfileDropdownRowContext;
}): ReactNode {
  const { profile, state, context } = props;
  const { onAnchorRemoved } = context;
  const registerAnchor = useCallback(
    (anchor: HTMLDivElement | null) => {
      if (anchor === null) return;
      return () => onAnchorRemoved(anchor);
    },
    [onAnchorRemoved],
  );
  const visibleDisabledReason =
    props.grouped && !profile.enabled && !state.rowDisabled
      ? null
      : state.refusedPickReason;
  return (
    <DropdownMenuItem
      ref={registerAnchor}
      id={props.selectionId}
      data-profile-choice=""
      disabled={state.rowDisabled}
      aria-disabled={
        state.rowDisabled ||
        profileSelectionBlocked(
          profile,
          context.eligibilityControls,
          props.enablementPending,
        ) ||
        undefined
      }
      aria-label={
        props.enablementPending
          ? `${state.accessibleLabel}, Updating`
          : state.accessibleLabel
      }
      aria-keyshortcuts={state.usageEntry?.fetchEligible ? "R" : undefined}
      aria-current={state.selected ? "true" : undefined}
      className={cn(
        "min-w-0 flex-1",
        context.picker !== null && "min-h-8",
        visibleDisabledReason !== null && "flex-col items-start gap-0.5",
      )}
      onFocus={(event) =>
        context.onPreview(state.commitId, event.currentTarget)
      }
      onPointerMove={(event) =>
        context.onPreview(state.commitId, event.currentTarget)
      }
      onKeyDown={focusSiblingProfileSwitch}
      onSelect={(event) => {
        if (
          profileSelectionBlocked(
            profile,
            context.eligibilityControls,
            props.enablementPending,
          )
        ) {
          event.preventDefault();
          return;
        }
        context.onSelectProfile(state.commitId);
      }}
    >
      <ProfileSelectionContents
        profile={profile}
        state={state}
        grouped={props.grouped}
        enablementPending={props.enablementPending}
      />
      {visibleDisabledReason !== null ? (
        <span className="pl-5.5 text-left text-overline leading-tight text-muted-foreground">
          {visibleDisabledReason}
        </span>
      ) : null}
    </DropdownMenuItem>
  );
}

function ProfileSelectionContents(props: {
  readonly grouped: boolean;
  readonly profile: ProviderProfile;
  readonly state: ProfileDropdownRowState;
  readonly enablementPending: boolean;
}): ReactNode {
  const { profile, state } = props;
  const { terminalLine } = state;
  const otherNames = profileOtherNames(profile);
  // The chips take the name's spare width so they sit beside it.
  const nameGrows = otherNames.length === 0;
  return (
    <span className="flex w-full min-w-0 items-center gap-1.5">
      <AccentDot
        profileId={profile.profileId}
        accentColor={profile.accentColor}
        label={null}
        variant="inline"
        size="default"
        className={undefined}
      />
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {terminalLine === null ? (
          <span className={cn("flex min-w-0 flex-col", nameGrows && "flex-1")}>
            <span className="truncate">{state.identity.label}</span>
            {state.identity.badge === null ? null : (
              <span className="truncate text-ui-xs text-muted-foreground">
                {state.identity.badge}
              </span>
            )}
          </span>
        ) : (
          <span className={cn("flex min-w-0 flex-col", nameGrows && "flex-1")}>
            <span className="truncate">{state.identity.label}</span>
            <span className="truncate text-overline text-muted-foreground">
              {terminalLine}
            </span>
          </span>
        )}
        {nameGrows ? null : (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <ProfileOtherNameChips otherNames={otherNames} />
          </span>
        )}
        {terminalLine === null ? null : (
          <LocalSignInNote label={state.identity.badge} />
        )}
        {!props.grouped || props.enablementPending ? (
          <ProfileEnablementLabel
            enabled={profile.enabled}
            pending={props.enablementPending}
          />
        ) : null}
      </span>
      {!props.grouped && state.statusSuffix !== null ? (
        <span className="min-w-0 max-w-1/3 truncate text-muted-foreground">
          {state.statusSuffix}
        </span>
      ) : null}
      {state.usageEntry !== undefined &&
      profile.enabled &&
      // Its row end holds the sign-in button instead.
      !(props.grouped && profilePickerSection(profile) === "Needs sign-in") ? (
        <ProfileUsageCompactMeter entry={state.usageEntry} />
      ) : null}
      <ProfileShortcut
        shortcutHint={state.shortcutHint}
        rowDisabled={state.rowDisabled}
        profileEnabled={profile.enabled}
        enablementPending={props.enablementPending}
      />
      {/* Every row keeps the slot, so the check has its own column. */}
      <span className="flex size-4 shrink-0 items-center justify-center">
        {state.selected ? <CheckIcon className="size-4" aria-hidden /> : null}
      </span>
    </span>
  );
}

function ProfileEnablementLabel(props: {
  readonly enabled: boolean;
  readonly pending: boolean;
}): ReactNode {
  if (props.pending) {
    return <span className="shrink-0 text-muted-foreground">Updating</span>;
  }
  if (!props.enabled) {
    return <span className="shrink-0 text-muted-foreground">Disabled</span>;
  }
  return null;
}

function ProfileShortcut(props: {
  readonly shortcutHint: ProfileDropdownShortcutHint | null;
  readonly rowDisabled: boolean;
  readonly profileEnabled: boolean;
  readonly enablementPending: boolean;
}): ReactNode {
  if (
    props.shortcutHint === null ||
    props.rowDisabled ||
    !props.profileEnabled ||
    props.enablementPending
  ) {
    return null;
  }
  return (
    <DropdownMenuShortcut
      data-testid={`model-profile-digit-${props.shortcutHint.digit}`}
    >
      <Kbd className="tabular-nums" variant="mono">
        {props.shortcutHint.label}
      </Kbd>
    </DropdownMenuShortcut>
  );
}

function TriggerEnablementSwitch(props: {
  readonly controls: ProfileDropdownEligibilityControls | null;
  readonly profile: ProviderProfile | null;
  readonly selectionId: string;
}): ReactNode {
  const { controls, profile } = props;
  if (controls === null || profile === null) return null;
  if (!controls.offered(profile)) return null;
  const commitId = profileCommitId(profile);
  return (
    <span className="pointer-events-none absolute end-10 top-1/2 z-10 flex -translate-y-1/2 items-center gap-2 text-ui-xs text-muted-foreground">
      {/* For the eye: the switch's own name says the same with the profile's. */}
      {controls.onSetEnabled === null ? null : (
        <span aria-hidden className="hidden @md/profile:inline">
          Allow agents
        </span>
      )}
      <ProfileEnablementSwitch
        controls={controls}
        profile={profile}
        commitId={commitId}
        label={profileDisplayLabel(profile)}
        selectionId={props.selectionId}
        pending={controls.pending(commitId)}
        disabledReason={controls.disabledReason(profile)}
        className="pointer-events-auto"
      />
    </span>
  );
}

function ProfileEnablementSwitch(props: {
  readonly controls: ProfileDropdownEligibilityControls | null;
  readonly profile: ProviderProfile;
  readonly commitId: string | null;
  readonly label: string;
  readonly selectionId: string;
  readonly pending: boolean;
  readonly disabledReason: string | null;
  readonly className: string | undefined;
}): ReactNode {
  if (props.controls?.offered(props.profile) !== true) return null;
  const onSetEnabled = props.controls.onSetEnabled;
  // A reader sees the state where an editor sees the switch.
  if (onSetEnabled === null) {
    return (
      <span
        className={cn(
          "shrink-0 text-ui-xs text-muted-foreground",
          props.className,
        )}
      >
        {props.profile.enabled ? "On" : "Off"}
      </span>
    );
  }
  return (
    <TooltipWrapper
      label={profileEnablementTooltipText(
        props.profile.enabled,
        props.disabledReason,
      )}
      side="right"
      sideOffset={6}
      align={undefined}
    >
      {/* Keep Tooltip's `data-state` on this neutral wrapper. Putting its
          trigger directly on Switch overwrites Switch's own checked state,
          which removes the checked track fill. */}
      <span className={cn("inline-flex shrink-0", props.className)}>
        <Switch
          aria-label={`Allow agents to use ${props.label}`}
          checked={props.profile.enabled}
          disabled={props.pending}
          aria-disabled={props.disabledReason !== null || undefined}
          className="relative before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft") return;
            event.preventDefault();
            document.getElementById(props.selectionId)?.focus();
          }}
          onCheckedChange={(enabled) => {
            if (props.disabledReason !== null) return;
            onSetEnabled(props.commitId, enabled);
          }}
        />
      </span>
    </TooltipWrapper>
  );
}

function profileRowFaded(
  profile: ProviderProfile,
  state: ProfileDropdownRowState,
  enablementPending: boolean,
): boolean {
  return (
    state.statusSuffix !== null ||
    state.rowDisabled ||
    !profile.enabled ||
    enablementPending
  );
}

function profileSelectionBlocked(
  profile: ProviderProfile,
  eligibilityControls: ProfileDropdownEligibilityControls | null,
  enablementPending: boolean,
): boolean {
  return (
    (!profile.enabled && eligibilityControls === null) || enablementPending
  );
}

function focusSiblingProfileSwitch(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowRight") return;
  const group = event.currentTarget.closest("[role='group']");
  const profileSwitch = group?.querySelector(
    "[role='switch'], [data-profile-sign-in]",
  );
  if (!(profileSwitch instanceof HTMLElement)) return;
  event.preventDefault();
  profileSwitch.focus();
}

/** Every per-row derived value the `.map()` callback needs, computed in one
 *  place - split out purely to keep that callback's branch count down. */
function computeProfileRowState(input: {
  readonly profile: ProviderProfile;
  readonly index: number | undefined;
  readonly checkedProfile: ProviderProfile | null;
  readonly shortcutHintForIndex: (
    index: number,
  ) => ProfileDropdownShortcutHint | null;
  readonly usagePresentation: ProfileDropdownUsagePresentation | null;
  readonly admissionByProfileId: ReadonlyMap<
    string | null,
    ProfileRowAdmission
  > | null;
  readonly showTerminalBadge: boolean;
  readonly terminalComputerName: string | null;
  readonly terminalLine: string | null;
  readonly offersSignIns: boolean;
  /** A pick of the row is refused because its account is disabled and the list offers no switch. */
  readonly disabledPickRefused: boolean;
}): ProfileDropdownRowState {
  const statusSuffix = profileRowStatusSuffix(
    input.profile,
    input.offersSignIns,
  );
  const commitId = profileCommitId(input.profile);
  const identity = profileDropdownIdentity(
    input.profile,
    input.showTerminalBadge,
    input.terminalComputerName,
  );
  const shortcutHint =
    input.index === undefined ? null : input.shortcutHintForIndex(input.index);
  const usageEntry = input.usagePresentation?.entries.get(commitId);
  const selected =
    input.checkedProfile !== null &&
    commitId === profileCommitId(input.checkedProfile);
  const admission = input.admissionByProfileId?.get(commitId) ?? null;
  const rowDisabled = admission?.disabled === true;
  const refusedPickReason = refusedPickReasonOf(
    rowDisabled ? admission : null,
    input.disabledPickRefused,
  );
  const { terminalLine } = input;
  const accessibleLabel = profileRowAccessibleLabel({
    identity,
    profile: input.profile,
    selected,
    statusSuffix,
    usageEntry,
    admissionReason: admission?.reason ?? refusedPickReason,
    enabled: input.profile.enabled,
    terminalLine,
  });
  return {
    statusSuffix,
    commitId,
    identity,
    shortcutHint,
    usageEntry,
    selected,
    admission,
    rowDisabled,
    refusedPickReason,
    accessibleLabel,
    terminalLine,
  };
}

/** A disabled admission's reason wins; else a disabled account's, when its pick is refused. */
function refusedPickReasonOf(
  disabledAdmission: ProfileRowAdmission | null,
  disabledPickRefused: boolean,
): string | null {
  const admissionReason = disabledAdmission?.reason ?? null;
  if (admissionReason !== null) return admissionReason;
  return disabledPickRefused ? PROFILE_DISABLED_HINT : null;
}

/** Wraps a row whose pick is refused in a tooltip naming why; passes any other
 *  row through unchanged. */
function refusalTooltipRow(
  state: ProfileDropdownRowState,
  grouped: boolean,
  row: ReactNode,
): ReactNode {
  // A sectioned row keeps its reason off the row itself.
  const reason =
    state.admission?.reason ?? (grouped ? state.refusedPickReason : null);
  if (reason === null) return row;
  return (
    <TooltipWrapper
      label={reason}
      side="right"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="flex w-full">{row}</span>
    </TooltipWrapper>
  );
}

interface ProfileDropdownIdentity {
  readonly label: string;
  readonly badge: string | null;
}

function profileDropdownTrigger(
  pin: ProfileDropdownProps["pin"],
  profile: ProviderProfile | null,
  showTerminalBadge: boolean,
  computerName: string | null,
): ProfileDropdownIdentity {
  if (profile !== null)
    return profileDropdownIdentity(profile, showTerminalBadge, computerName);
  const label =
    pin.kind === "row"
      ? ""
      : ((pin.kind === "terminal" ? pin.label : undefined) ??
        unlistedProfilePinText(pin.kind));
  return { label, badge: null };
}

function profileDropdownIdentity(
  profile: ProviderProfile,
  showTerminalBadge: boolean,
  computerName: string | null,
): ProfileDropdownIdentity {
  const label = profileDisplayLabel(profile);
  if (profile.kind !== "ambient" || !showTerminalBadge) {
    return { label, badge: null };
  }
  const localSignIn = localSignInOnComputer(computerName);
  return label === LOCAL_SIGN_IN_LABEL
    ? { label: localSignIn, badge: null }
    : { label, badge: localSignIn };
}

function accessibleProfileIdentity(identity: ProfileDropdownIdentity): string {
  return identity.badge === null
    ? identity.label
    : `${identity.label}, ${identity.badge}`;
}

function LocalSignInNote(props: { readonly label: string | null }): ReactNode {
  if (props.label === null) return null;
  return (
    <span className="max-w-1/2 shrink-0 truncate text-ui-xs text-muted-foreground">
      {props.label}
    </span>
  );
}

function profileRowAccessibleLabel(input: {
  readonly identity: ProfileDropdownIdentity;
  readonly profile: ProviderProfile;
  readonly selected: boolean;
  readonly statusSuffix: string | null;
  readonly usageEntry: ProfileDropdownUsageEntry | undefined;
  /** The row's admission-disabled reason (`ProfileRowAdmission.reason`), when
   *  set. Radix skips a disabled item during roving-focus arrow navigation,
   *  so the tooltip that also renders this text is hover-only for keyboard/AT
   *  users - folding it into the accessible name is what makes the reason
   *  perceivable to them at all. */
  readonly admissionReason: string | null;
  readonly enabled: boolean;
  readonly terminalLine: string | null;
}): string {
  const terminalLine =
    input.terminalLine === null ? "" : `, ${input.terminalLine}`;
  const otherNames = profileOtherNames(input.profile);
  const otherNamesText =
    otherNames.length === 0 ? "" : `, ${otherNamesAccessibleText(otherNames)}`;
  const label = `${accessibleProfileIdentity(input.identity)}${terminalLine}${otherNamesText}`;
  const base = profileRowAccessibleLabelBase(input, label);
  const eligibility = input.enabled ? base : `${base}, Disabled`;
  if (input.admissionReason === null) return eligibility;
  return `${eligibility}, ${input.admissionReason}`;
}

function profileRowAccessibleLabelBase(
  input: {
    readonly profile: ProviderProfile;
    readonly selected: boolean;
    readonly statusSuffix: string | null;
    readonly usageEntry: ProfileDropdownUsageEntry | undefined;
  },
  label: string,
): string {
  if (input.usageEntry === undefined) {
    if (input.statusSuffix === null) return label;
    return `${label}, ${input.statusSuffix}`;
  }
  const selection = input.selected ? "Selected" : "Not selected";
  const status = input.statusSuffix ?? profileAuthStatusText(input.profile);
  return `${label}, ${status}, ${selection}, ${profileUsageAccessibleStatus(input.usageEntry.projection)}`;
}

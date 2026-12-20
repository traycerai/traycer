import { ProfileUsageSignInMenuItem } from "@/components/providers/profile-usage-sign-in-menu-item";
import { CheckIcon, ChevronDown, Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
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
  /** A null pin asks for an account before the picker can show models. */
  readonly pin: ProfilePinResolution | null;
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

/**
 * Shared profile switcher (multi-profile UX overhaul, 2026-07-09 wireframe):
 * one compact dropdown reused by the model picker (replacing the old chip
 * strip) and Settings' profile-scoped provider section. Closed: accent dot +
 * active profile name + chevron. Open: one row per profile (dot + name +
 * status suffix for signed-out/unavailable + optional shortcut hint), then a
 * separator and a final "Add a profile" row.
 */
export function ProfileDropdown(props: ProfileDropdownProps) {
  return <ProfileDropdownView props={props} trigger={null} openHandle={null} />;
}

export function ProfileDropdownWithTrigger({
  trigger,
  ...props
}: ProfileDropdownProps & { readonly trigger: ReactNode }) {
  return (
    <ProfileDropdownView props={props} trigger={trigger} openHandle={null} />
  );
}

/** Opens the dropdown from outside it, as a press on its trigger does. */
export interface ProfileDropdownOpenHandle {
  readonly open: () => void;
}

/** A {@link ProfileDropdown} that a control elsewhere can open. */
export function ProfileDropdownWithOpenHandle({
  openHandle,
  ...props
}: ProfileDropdownProps & {
  readonly openHandle: Ref<ProfileDropdownOpenHandle>;
}) {
  return (
    <ProfileDropdownView props={props} trigger={null} openHandle={openHandle} />
  );
}

function ProfileDropdownView({
  props,
  trigger,
  openHandle,
}: {
  readonly props: ProfileDropdownProps;
  readonly trigger: ReactNode | null;
  readonly openHandle: Ref<ProfileDropdownOpenHandle> | null;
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
  const checkedProfile = pin?.kind === "row" ? pin.profile : null;
  const triggerProfile = checkedProfile ?? unresolvedTriggerProfile;
  const { identity: triggerIdentity, commitId: activeCommitId } =
    profileDropdownTrigger(
      pin,
      triggerProfile,
      showTerminalBadge,
      terminalComputerName,
    );
  const [open, setOpen] = useState(pin === null);
  const [previewProfileId, setPreviewProfileId] = useState<string | null>(
    activeCommitId,
  );
  const [previewAnchor, setPreviewAnchor] = useState<HTMLElement | null>(null);
  const changeOpen = (nextOpen: boolean): void => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setPreviewAnchor(null);
      return;
    }
    setPreviewProfileId(activeCommitId);
  };
  useImperativeHandle(openHandle, () => ({ open: () => changeOpen(true) }));
  const previewProfile = profiles.find(
    (profile) => profileCommitId(profile) === previewProfileId,
  );
  const previewEntry = usagePresentation?.entries.get(previewProfileId);
  const shortcutProfiles = resolveShortcutProfiles(
    profiles,
    profileEnablementPending,
    eligibilityControls,
  );

  const preview = (profileId: string | null, anchor: HTMLElement): void => {
    setPreviewProfileId(profileId);
    setPreviewAnchor(anchor);
  };
  const rowContext: ProfileDropdownRowContext = {
    checkedProfile,
    rowIdPrefix,
    previewProfileId,
    onPreview: preview,
    onPreviewAnchor: setPreviewAnchor,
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

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={changeOpen}>
      <div className={trigger === null ? "relative w-full" : "relative"}>
        <DropdownMenuTrigger asChild>
          {trigger ?? (
            <button
              id={triggerId}
              type="button"
              aria-label={profileTriggerAccessibleLabel(
                providerLabel,
                triggerIdentity,
                triggerProfile?.enabled ?? true,
              )}
              className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 text-ui-sm text-foreground outline-none transition-colors hover:bg-input/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-open:bg-input/30 dark:bg-input/30 dark:hover:bg-input/50"
            >
              <ProfileTriggerContents
                profile={triggerProfile}
                identity={triggerIdentity}
                besideSwitch={
                  triggerProfile !== null && eligibilityControls !== null
                }
              />
              <ChevronDown
                data-slot="profile-dropdown-chevron"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </button>
          )}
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
        className="min-w-[var(--radix-dropdown-menu-trigger-width)]"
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
            usagePresentation === null ||
            event.key.toLowerCase() !== "r" ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          const entry = usagePresentation.entries.get(previewProfileId);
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
        {profiles.map((profile, index) => (
          <Fragment key={profile.profileId}>
            <ProfileDropdownRow
              profile={profile}
              index={index}
              shortcutIndex={
                profiles
                  .slice(0, index)
                  .filter((candidate) => shortcutProfiles.includes(candidate))
                  .length
              }
              context={rowContext}
            />
            <ProfileUsageSignInMenuItem
              profile={profile}
              entry={usagePresentation?.entries.get(profileCommitId(profile))}
              isHostReady={usagePresentation?.isHostReady === true}
            />
          </Fragment>
        ))}
        {localSignIns}
        {onCreateProfile !== null ? (
          <>
            <DropdownMenuSeparator />
            <TooltipWrapper
              label={createProfileDisabledReason}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              {/* `flex w-full`, not `inline-flex`: the guard becomes the menu
                  content's layout child, and a shrink-to-fit one would narrow
                  the row to its text. */}
              <span className="flex w-full">
                <DropdownMenuItem
                  disabled={createProfileDisabled}
                  onSelect={onCreateProfile}
                >
                  <Plus className="size-3.5" />
                  Add a profile
                </DropdownMenuItem>
              </span>
            </TooltipWrapper>
          </>
        ) : null}
      </DropdownMenuContent>
      {usagePresentation !== null &&
      open &&
      previewProfile !== undefined &&
      previewEntry !== undefined ? (
        <ProfileUsageSidecar
          anchor={previewAnchor}
          profile={previewProfile}
          entry={previewEntry}
          isHostReady={usagePresentation.isHostReady}
        />
      ) : null}
    </DropdownMenu>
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
          props.besideSwitch && "pe-12",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left font-medium">
          {identity.label}
        </span>
        <LocalSignInBadge label={identity.badge} />
        {!profile.enabled ? (
          <span className="shrink-0 text-muted-foreground">Disabled</span>
        ) : null}
      </span>
    </>
  );
}

interface ProfileDropdownRowContext {
  readonly checkedProfile: ProviderProfile | null;
  readonly rowIdPrefix: string;
  readonly previewProfileId: string | null;
  readonly onPreview: (profileId: string | null, anchor: HTMLElement) => void;
  readonly onPreviewAnchor: (anchor: HTMLElement) => void;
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
  readonly index: number;
  readonly shortcutIndex: number;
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
  const selectionId = `${props.context.rowIdPrefix}-profile-${props.index}`;
  const selection = (
    <ProfileSelectionControl
      profile={props.profile}
      state={state}
      selectionId={selectionId}
      enablementPending={enablementPending}
      context={props.context}
    />
  );
  return (
    <div
      role="group"
      aria-label={`${state.identity.label} profile controls`}
      className={cn(
        "flex w-full items-center gap-1 rounded-sm pr-1",
        profileRowFaded(props.profile, state, enablementPending) &&
          "opacity-60",
      )}
    >
      {admissionTooltipRow(state.admission, selection)}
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

function ProfileSelectionControl(props: {
  readonly profile: ProviderProfile;
  readonly state: ProfileDropdownRowState;
  readonly selectionId: string;
  readonly enablementPending: boolean;
  readonly context: ProfileDropdownRowContext;
}): ReactNode {
  const { profile, state, context } = props;
  const visibleDisabledReason = visibleProfileDisabledReason(state);
  return (
    <DropdownMenuItem
      id={props.selectionId}
      ref={(node) => {
        if (state.commitId === context.previewProfileId && node !== null) {
          context.onPreviewAnchor(node);
        }
      }}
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
          <span className={cn("min-w-0 truncate", nameGrows && "flex-1")}>
            {state.identity.label}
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
        <LocalSignInBadge label={state.identity.badge} />
        <ProfileEnablementLabel
          enabled={profile.enabled}
          pending={props.enablementPending}
        />
      </span>
      {state.statusSuffix !== null ? (
        <span className="min-w-0 max-w-1/3 truncate text-muted-foreground">
          {state.statusSuffix}
        </span>
      ) : null}
      {state.usageEntry !== undefined ? (
        <ProfileUsageCompactMeter entry={state.usageEntry} />
      ) : null}
      <ProfileShortcut
        shortcutHint={state.shortcutHint}
        rowDisabled={state.rowDisabled}
        profileEnabled={profile.enabled}
        enablementPending={props.enablementPending}
      />
      <span className="pointer-events-none flex size-4 shrink-0 items-center justify-center">
        {state.selected ? <CheckIcon className="size-4" /> : null}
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
  const commitId = profileCommitId(profile);
  return (
    <ProfileEnablementSwitch
      controls={controls}
      profile={profile}
      commitId={commitId}
      label={profileDisplayLabel(profile)}
      selectionId={props.selectionId}
      pending={controls.pending(commitId)}
      disabledReason={controls.disabledReason(profile)}
      className="absolute end-10 top-1/2 z-10 -translate-y-1/2"
    />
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
  if (props.controls === null) return null;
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

function visibleProfileDisabledReason(
  state: ProfileDropdownRowState,
): string | null {
  return state.refusedPickReason;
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
  const profileSwitch = group?.querySelector("[role='switch']");
  if (!(profileSwitch instanceof HTMLElement)) return;
  event.preventDefault();
  profileSwitch.focus();
}

/** Every per-row derived value the `.map()` callback needs, computed in one
 *  place - split out purely to keep that callback's branch count down. */
function computeProfileRowState(input: {
  readonly profile: ProviderProfile;
  readonly index: number;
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
  const shortcutHint = input.shortcutHintForIndex(input.index);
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

/** Wraps a disabled-with-reason row in a tooltip; passes an admitted (or
 *  reasonless) row through unchanged. Split out of the row `.map()` purely to
 *  keep that callback's branch count down. */
function admissionTooltipRow(
  admission: ProfileRowAdmission | null,
  row: ReactNode,
): ReactNode {
  if (admission === null || admission.reason === null) return row;
  return (
    <TooltipWrapper
      label={admission.reason}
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
): {
  readonly identity: ProfileDropdownIdentity;
  readonly commitId: string | null;
} {
  if (profile !== null) {
    return {
      identity: profileDropdownIdentity(
        profile,
        showTerminalBadge,
        computerName,
      ),
      commitId: profileCommitId(profile),
    };
  }
  if (pin === null) {
    return {
      identity: { label: "Choose an account", badge: null },
      commitId: null,
    };
  }
  const label =
    pin.kind === "row"
      ? ""
      : ((pin.kind === "terminal" ? pin.label : undefined) ??
        unlistedProfilePinText(pin.kind));
  return { identity: { label, badge: null }, commitId: null };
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

function LocalSignInBadge(props: { readonly label: string | null }): ReactNode {
  if (props.label === null) return null;
  return (
    <Badge variant="muted" className="h-5 max-w-1/2" size="xs">
      <span className="truncate">{props.label}</span>
    </Badge>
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

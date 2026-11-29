import type { ChatSessionAnchor } from "@traycer/protocol/persistence/epic/schemas";
import { useChatAccountWaitAnchor } from "./use-chat-account-wait";
import { useStore } from "zustand";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ReactNode } from "react";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { ChatComposerBannerPortal } from "@/components/chat/composer/chat-composer-banner-portal";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import type { ChatAccountWait } from "@traycer/protocol/host/agent/gui/subscribe";
import { providerIdSchema } from "@traycer/protocol/host/provider-ids";
import { Button } from "@/components/ui/button";
import { ProfileDropdownWithTrigger } from "@/components/providers/profile-dropdown";
import {
  PAUSED_ON_PROFILE_BODY_TEXT,
  PERSON_NOTICE_TEXT,
  REMOVED_PROFILE_PIN_TEXT,
  SIGN_IN_AGAIN_DIALOG_TITLE,
  USE_ANOTHER_PROFILE_TEXT,
  pausedOnProfileTitleText,
} from "@/components/providers/profile-sync-copy";
import {
  profileDisplayLabel,
  removedProfilesForProvider,
  resolvedProfileRow,
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { computerNameFromLabel } from "@/lib/host/host-name";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  guiHarnessIdToProviderId,
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";

function AccountWaitCard({
  wait,
  hostId,
  toolbarStore,
  canAct,
  list,
  epicId,
  chatId,
}: {
  readonly wait: ChatAccountWait;
  readonly hostId: string;
  readonly toolbarStore: ComposerToolbarStore;
  readonly canAct: boolean;
  readonly list: ProvidersListResponse | undefined;
  readonly epicId: string | null;
  readonly chatId: string;
}) {
  const anchor = useChatAccountWaitAnchor(epicId, chatId, hostId);
  const selection = useStore(toolbarStore, (state) => state.selection);
  const { profile, sourceLabel, sourceProviderId } = accountWaitProfile({
    list,
    wait,
    harnessId: selection.harnessId,
    anchor,
    hostId,
  });
  const pickerProviderId = guiHarnessIdToProviderId(selection.harnessId);
  const pickerProvider = list?.providers.find(
    (row) => row.providerId === pickerProviderId,
  );
  const pickerProfiles = pickerProvider?.profiles ?? [];
  const hostLabel = useHostDirectoryEntry(hostId)?.label ?? null;
  const { openSettings } = useSystemTabModalActions();
  const signIn = (): void => {
    if (profile === null) return;
    carryViewedHostIntoSettingsScope(hostId);
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId:
        sourceProviderId === null
          ? selection.harnessId
          : providerIdToGuiHarnessId(sourceProviderId),
      hostId,
      profileId: profile.profileId,
      startSignIn: true,
    });
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  };
  const canSignIn = wait.reason === "needs-sign-in" && profile !== null;
  const showRemovedLabel =
    wait.reason === "removed" && sourceProviderId !== null;
  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-border bg-card p-3 text-ui-sm">
      <AccountWaitIdentity
        sourceLabel={sourceLabel}
        reason={wait.reason}
        computerName={computerNameFromLabel(hostLabel, hostId)}
        showRemovedLabel={showRemovedLabel}
      />
      <div className="flex flex-wrap items-center gap-2">
        {canSignIn ? (
          <Button size="sm" onClick={signIn} disabled={!canAct}>
            {SIGN_IN_AGAIN_DIALOG_TITLE}
          </Button>
        ) : null}
        <ProfileDropdownWithTrigger
          trigger={
            <Button
              size="sm"
              variant={canSignIn ? "outline" : "default"}
              disabled={!canAct}
            >
              {USE_ANOTHER_PROFILE_TEXT}
            </Button>
          }
          providerLabel={
            pickerProvider === undefined
              ? ""
              : providerDisplayName(pickerProvider.providerId)
          }
          profiles={pickerProfiles}
          pin={resolveProfilePin(
            pickerProfiles,
            removedProfilesForProvider(list, pickerProviderId),
            selection.profileId,
          )}
          onSelectProfile={(profileId) => {
            if (!canAct) return;
            commitProfileSelection(toolbarStore, profileId);
          }}
          onCreateProfile={null}
          createProfileDisabled={false}
          createProfileDisabledReason={undefined}
          shortcutHintForIndex={() => null}
          profileEnablementPending={null}
          contentContainer={null}
          onCloseAutoFocus={null}
          usagePresentation={null}
          eligibilityControls={null}
          admissionByProfileId={null}
          showTerminalBadge
          terminalComputerName={null}
        />
      </div>
    </div>
  );
}

export function AccountWaitSurface({
  wait,
  hostId,
  toolbarStore,
  canAct,
  children,
  providersList,
  epicId,
  chatId,
}: {
  readonly epicId: string | null;
  readonly chatId: string;
  readonly providersList: ProvidersListResponse | undefined;
  readonly wait: ChatAccountWait | null;
  readonly hostId: string;
  readonly toolbarStore: ComposerToolbarStore;
  readonly canAct: boolean;
  readonly children: ReactNode;
}) {
  const readingWidth = useReadingWidthStyle();
  if (wait === null) return children;
  return (
    <ChatComposerBannerPortal>
      <div className="pointer-events-none px-4">
        <div
          className={cn(
            "pointer-events-auto mx-auto w-full bg-canvas pt-4",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          <AccountWaitCard
            list={providersList}
            epicId={epicId}
            chatId={chatId}
            wait={wait}
            hostId={hostId}
            toolbarStore={toolbarStore}
            canAct={canAct}
          />
        </div>
      </div>
    </ChatComposerBannerPortal>
  );
}

function accountWaitProfile({
  list,
  wait,
  harnessId,
  anchor,
  hostId,
}: {
  readonly list: ProvidersListResponse | undefined;
  readonly wait: ChatAccountWait;
  readonly harnessId: GuiHarnessId;
  readonly anchor: ChatSessionAnchor | null;
  readonly hostId: string;
}) {
  const providerId =
    wait.source?.providerId ?? guiHarnessIdToProviderId(harnessId);
  const provider = list?.providers.find((row) => row.providerId === providerId);
  const profiles = provider?.profiles ?? [];
  const profile =
    wait.source === null
      ? null
      : resolvedProfileRow(
          profiles,
          removedProfilesForProvider(list, providerId),
          wait.source.profileId,
        );
  const removedSource = removedProfilesForProvider(list, providerId).find(
    (entry) => entry.profileId === wait.source?.profileId,
  );
  const sourceLabel = accountWaitSourceLabel({
    profile,
    removedSource,
    anchor,
    hostId,
    providerId,
  });
  const parsedProvider = providerIdSchema.safeParse(wait.source?.providerId);
  const sourceProviderId = parsedProvider.success ? parsedProvider.data : null;
  return { profile, sourceLabel, sourceProviderId };
}

function AccountWaitIdentity({
  sourceLabel,
  reason,
  computerName,
  showRemovedLabel,
}: {
  readonly sourceLabel: string | null;
  readonly reason: ChatAccountWait["reason"];
  readonly computerName: string;
  readonly showRemovedLabel: boolean;
}) {
  if (sourceLabel !== null && reason === "waiting-for-traycer")
    return (
      <>
        <strong>{pausedOnProfileTitleText(sourceLabel, computerName)}</strong>
        <div className="text-muted-foreground">
          {PAUSED_ON_PROFILE_BODY_TEXT}
        </div>
      </>
    );
  if (sourceLabel !== null)
    return (
      <>
        <strong>{sourceLabel}</strong>
        <div className="text-muted-foreground">
          {reason === "removed"
            ? REMOVED_PROFILE_PIN_TEXT
            : PERSON_NOTICE_TEXT["needs-sign-in"]}
        </div>
      </>
    );
  return showRemovedLabel ? (
    <div className="text-muted-foreground">{REMOVED_PROFILE_PIN_TEXT}</div>
  ) : null;
}

function accountWaitSourceLabel({
  profile,
  removedSource,
  anchor,
  hostId,
  providerId,
}: {
  readonly profile: ProviderProfile | null;
  readonly removedSource: RemovedProviderProfile | undefined;
  readonly anchor: ChatSessionAnchor | null;
  readonly hostId: string;
  readonly providerId: string | null;
}): string | null {
  if (profile !== null) return profileDisplayLabel(profile);
  if (removedSource === undefined || anchor === null) return null;
  if (
    anchor.hostId !== hostId ||
    guiHarnessIdToProviderId(anchor.harnessId) !== providerId
  )
    return null;
  if (anchor.profileId === null) return null;
  if (
    anchor.profileId !== removedSource.profileId &&
    !removedSource.aliases.includes(anchor.profileId)
  )
    return null;
  const label = anchor.labelSnapshot;
  if (label === null || label.trim().length === 0) return null;
  if (label === anchor.profileId || label === removedSource.profileId)
    return null;
  return label;
}

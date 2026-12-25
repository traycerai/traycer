import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOnAutomaticHostMove } from "@/hooks/composer/use-staging-reset-on-move";
import { teamFirstChatLine } from "@/components/home/composer/landing-owner-model";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { bindLandingAdoptionHost } from "@/lib/drafts/draft-mirror-coordinator";
import { useNewChatPrestartOwner } from "@/lib/epics/new-chat-prestart";
import { stageConfigurationCopy } from "@/lib/sandboxes/sandbox-stage-model";
import { newSandboxRowLabel } from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";
import { withoutDefaultAccount } from "@/stores/composer/composer-toolbar-store";
import {
  setDefaultDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import type { ComputerClient } from "../../../client";
import {
  Composer,
  type ComposerHandle,
  type ComposerMessage,
} from "../../chat/composer/Composer";
import { landingDraftKey } from "../../chat/composer/draft-port";
import { EyeButton } from "../../chat/header/ViewEye";
import { useRun, type RunChange } from "../../chat/pickers/run";
import { holdDraftMirror } from "../../drafts";
import {
  endFirstRunGuide,
  learnFirstRunStep,
  useFirstRunGuide,
} from "../../onboarding/FirstRunTip";
import { SetupReminder } from "../../onboarding/SetupReminder";
import { AppText, Chip, haptic, PrimaryButton, toast } from "../../parts";
import { useWallpaper } from "../../settings/app/wallpaper";
import { WallpaperPicture } from "../../settings/app/WallpaperPicture";
import { useNavigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { HostOrNewPicker } from "../computers/HostPicker";
import {
  dropNewSandbox,
  keepNewSandbox,
  useNewSandbox,
  type NewSandboxPick,
} from "../computers/new-sandbox";
import {
  placeNewDraftsBy,
  usePlacement,
  type Placement,
} from "../computers/placement";
import { CreateRefused, refusalToast, type Remote } from "../creation";
import { ImportAnnouncement } from "../session-import/Announcement";
import { openStartDrafts } from "../drafts/DraftsSheet";
import { FACTORY_TEXT, useStartDraftId } from "../drafts/open";
import { useDraftCount } from "../drafts/rows";
import { takesPicturesByHash } from "../launch";
import { openFolders } from "../workspace/FolderSheet";
import { useFolders, useLendFolders, type Folders } from "../workspace/folders";
import { AccessNotice } from "./AccessNotice";
import { Hero } from "./Hero";
import { StartTip } from "./StartTip";
import { fileElsewhere } from "./files";
import { useHeldLaunch, type HeldLaunch } from "./held";
import { openLanded, useOnScreen, type Landed } from "./landed";
import { LeavingMessage, useDeparture, type Departure } from "./Leaving";
import { Prestart } from "./Prestart";
import { SandboxLine } from "./SandboxLine";
import { startSandbox, useSandboxStarts } from "./sandbox-starts";
import { retryLaunch, sendDraft } from "./send";

const NO_TASK: ReadonlySet<string> = new Set();

/** The start page: a greeting, the message, and where the task will run. */
export function HomeScreen({ computer }: { computer: ComputerClient }) {
  // A draft takes the folders of the computer it will run on when it is made.
  useMemo(() => placeNewDraftsBy(computer), [computer]);
  const id = useStartDraftId();
  const placement = usePlacement(computer);
  useDraftSync(placement.picked ? placement.client : computer);
  const departure = useDeparture(computer.remote?.hostId ?? null, id);
  return (
    <View style={styles.fill}>
      {id !== null && (
        <Start
          key={id}
          computer={computer}
          draftId={id}
          placement={placement}
          departure={departure}
        />
      )}
      {departure.shown !== null && <LeavingMessage content={departure.shown} />}
    </View>
  );
}

/** Keeps the start page's drafts and the computer's copies in step. */
function useDraftSync(client: ComputerClient | null) {
  const hostId = client?.remote?.hostId ?? null;
  useEffect(() => {
    if (client === null || hostId === null) return;
    bindLandingAdoptionHost(hostId);
    const release = holdDraftMirror(client);
    return () => {
      release();
      bindLandingAdoptionHost(null);
    };
  }, [client, hostId]);
}

function Start({
  computer,
  draftId,
  placement,
  departure: { begin, stop, arrive },
}: {
  computer: ComputerClient;
  draftId: string;
  placement: Placement;
  departure: Departure;
}) {
  const navigator = useNavigator();
  const { hostId, remote } = placement;
  const here = placement.client ?? computer;
  const folders = useFolders({
    draftId,
    hostId: computer.simulated?.hostId ?? hostId,
    remote: computer.simulated ?? remote,
    computerName: placement.name,
  });
  useLendFolders(folders);
  useMoves(draftId, placement);
  useEffect(() => {
    useLandingDraftStore.getState().seedUnseededDraft(draftId, hostId);
  }, [draftId, hostId]);

  const settings = useLandingDraftStore(
    (state) => state.drafts.find((row) => row.id === draftId)?.settings ?? null,
  );
  const accountChosen = useLandingDraftStore(
    (state) =>
      state.drafts.find((row) => row.id === draftId)?.accountFollowsDefault ===
      false,
  );
  const userId = computer.remote?.userId ?? null;
  const pick = useNewSandbox(draftId, userId);
  const active = useScreenActive();
  const run = useRun({
    computer: here,
    target: { kind: "new", epicId: null, draftKey: draftId },
    settings,
    settingsPending: false,
    accountChosen,
    active,
    sandbox: pick !== null || placement.sleeping ? "staged" : null,
    onSettings: useCallback(
      (change: RunChange) =>
        useLandingDraftStore
          .getState()
          .setDraftRunSelection(
            draftId,
            change.remembered,
            !change.accountChosen,
          ),
      [draftId],
    ),
  });

  useMadeSandbox(draftId, pick, placement);
  const starting = useSandboxStarts(({ running }) => draftId in running);
  /** The sandbox a Send has to start first. `hostId` null makes one. */
  const sandbox = useMemo(
    () =>
      pick !== null
        ? { hostId: pick.hostId, name: pick.choice.name }
        : placement.sleeping
          ? { hostId, name: placement.name }
          : null,
    [pick, placement.sleeping, placement.name, hostId],
  );
  const teamId =
    pick === null
      ? placement.teamId
      : pick.choice.configuration.kind === "team"
        ? pick.choice.configuration.teamId
        : null;

  const held = useHeldLaunch(draftId, userId);
  const slot = useNewChatPrestartOwner();
  const composer = useRef<ComposerHandle>(null);
  useOnScreen(draftId);
  const open = useCallback(
    (landed: Landed) =>
      openLanded(navigator, computer.remote?.hostId ?? null, landed),
    [computer, navigator],
  );
  const start = useCallback(
    (message: ComposerMessage | null) =>
      sandbox === null
        ? Promise.resolve(false)
        : startSandbox({ ...sandbox, computer, draftId, message }),
    [sandbox, computer, draftId],
  );

  const submit = useCallback(
    async (message: ComposerMessage) => {
      if (computer.remote === null) {
        open(sampleTask(computer, message));
        return true;
      }
      if (sandbox !== null) {
        const elsewhere = fileElsewhere(message.typed);
        if (elsewhere === null) return start(message);
        toast({
          message: `${elsewhere} isn’t on this phone. Start the sandbox first, then attach it again.`,
          tone: "error",
        });
        return false;
      }
      if (remote === null) return false;
      begin(draftId, message.typed);
      try {
        const landed = await sendDraft({
          ...message,
          computer,
          remembered: withoutDefaultAccount(
            message.settings,
            run.store.getState(),
          ),
          remote,
          draftId,
          teamId,
          slot,
        });
        endFirstRunGuide();
        if (landed === null) stop();
        else void arrive(landed, here);
        return true;
      } catch (error) {
        stop();
        if (!(error instanceof CreateRefused)) throw error;
        toast(refusalToast(error));
        return false;
      }
    },
    [
      computer,
      remote,
      draftId,
      teamId,
      slot,
      open,
      sandbox,
      start,
      run,
      here,
      begin,
      stop,
      arrive,
    ],
  );

  const { rows } = folders;
  const roots = useMemo(
    () => rows.map((row) => ({ root: row.path, name: row.name })),
    [rows],
  );
  const greeting = useSettingsStore((state) => state.showGreeting);
  const history = useSettingsStore((state) => state.showRecentHistory);
  const { wallpaper, uri } = useWallpaper();
  const { width, height } = useWindowDimensions();
  const { bottom, left, right } = useSafeAreaInsets();
  const sideways = width > height && height < 560;
  const guide = useFirstRunGuide();
  const blocked =
    held !== null
      ? "Retry the previous task before sending another message."
      : starting
        ? "Wait for the sandbox to start."
        : sandbox !== null
          ? null
          : (placement.refusal ?? folders.blocked);
  return (
    <KeyboardAvoidingView behavior="padding" style={styles.fill}>
      {uri !== null && (
        <WallpaperPicture wallpaper={wallpaper} uri={uri} surface="page" />
      )}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        style={{ marginLeft: left, marginRight: right }}
        contentContainerStyle={[styles.page, { paddingBottom: 12 + bottom }]}
      >
        <AccessNotice hostId={computer.remote?.hostId ?? null} />
        <View
          style={
            !greeting && !history
              ? styles.grow
              : sideways
                ? styles.top
                : [styles.hero, { minHeight: height * 0.3 }]
          }
        >
          {greeting && !sideways && (
            <Hero
              folder={pick === null ? (folders.primary?.name ?? null) : null}
            />
          )}
          {guide && (
            <StartTip
              target="message"
              draftId={draftId}
              hasFolder={folders.primary !== null}
              arrow={32}
              onAction={() => composer.current?.focus()}
            />
          )}
        </View>
        <Composer
          handle={composer}
          variant="page"
          computer={here}
          taskId={null}
          taskTitle=""
          chatId={null}
          draftKey={landingDraftKey(draftId)}
          placeholder="Ask Traycer anything. @ mention for context"
          folders={roots}
          run={run}
          blocked={blocked}
          filesWait={sandbox !== null}
          turn={null}
          sideChats={null}
          picturesByHash={
            sandbox === null && remote !== null && takesPicturesByHash(remote)
          }
          onSubmit={submit}
          onFocus={null}
          above={
            held === null ? (
              <View style={styles.over}>
                <Idea
                  draftId={draftId}
                  onPick={() => {
                    composer.current?.insertText(FACTORY_TEXT);
                    composer.current?.focus();
                  }}
                />
                <DefaultView />
              </View>
            ) : (
              <Unanswered
                computer={computer}
                held={held}
                remote={remote}
                onLanded={open}
              />
            )
          }
          context={null}
          menu={[]}
        />
        <Where
          computer={computer}
          draftId={draftId}
          placement={placement}
          folders={folders}
          pick={pick}
          starting={starting}
          userId={userId}
          guide={guide}
        />
        <SandboxLine
          draftId={draftId}
          plan={
            sandbox === null
              ? null
              : {
                  text:
                    pick === null
                      ? "Sending the draft wakes this sandbox."
                      : "Sending the draft creates this sandbox. It starts with no folders.",
                  action: pick === null ? "Wake now" : "Create now",
                  onStart: () => void start(null),
                }
          }
        />
        <TeamLine teamId={teamId} />
        <View style={styles.grow} />
        <SetupReminder />
        <ImportAnnouncement computer={computer} />
        <Prestart
          slot={slot}
          draftId={draftId}
          remote={remote}
          run={run}
          folders={folders}
          able={active && blocked === null && sandbox === null}
        />
        {history && (
          <View style={styles.history}>
            <Chip
              label="View history"
              onPress={() => {
                haptic("tap");
                navigator.openDrawer();
              }}
            />
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Keeps a draft's folders and branch choices true to where it will run. */
function useMoves(
  draftId: string,
  { hostId, host, name, picked, pin }: Placement,
) {
  useEffect(() => {
    if (hostId !== null && host !== null)
      useLandingDraftStore
        .getState()
        .settleDraftPlacement(draftId, { hostId, byRule: !picked });
  }, [draftId, hostId, host, picked]);
  const label = useRef(name);
  useEffect(() => {
    label.current = name;
  }, [name]);
  useOnAutomaticHostMove({
    named: false,
    selection: pin,
    resolvedHostId: hostId,
    stagedAhead: false,
    // Branches and worktrees belong to the computer they were chosen on.
    onMove: useCallback(
      (previous: string) =>
        useWorktreeIntentStagingStore
          .getState()
          .releaseRepointedLandingDraft(
            { surface: "landing", hostId: previous, draftId },
            () =>
              toast({
                message: `Worktree and branch choices were reset for ${label.current}. Check the folder before sending.`,
              }),
          ),
      [draftId],
    ),
  });
}

/** Moves the draft onto the sandbox that was made for it. */
function useMadeSandbox(
  draftId: string,
  pick: NewSandboxPick | null,
  { pick: choose }: Placement,
) {
  const made = pick?.hostId ?? null;
  const coming = useSandboxStarts(
    ({ running }) => running[draftId]?.client === null,
  );
  useEffect(() => {
    if (made === null || coming) return;
    useLandingDraftStore.getState().restoreDraftWorkspaceForHost(draftId, made);
    choose(made);
    dropNewSandbox(draftId);
  }, [draftId, made, coming, choose]);
}

function sampleTask(
  computer: ComputerClient,
  { content }: ComposerMessage,
): Landed {
  const text = extractPlainTextFromComposerJSONContent(content).trim();
  const now = Date.now();
  const task = {
    id: globalThis.crypto.randomUUID(),
    title: text.replace(/\s+/g, " ").slice(0, 72),
    createdAt: now,
    updatedAt: now,
  };
  const chat = {
    id: globalThis.crypto.randomUUID(),
    kind: "bot" as const,
    title: "New bot",
    createdAt: now,
    updatedAt: now,
  };
  computer.addSample?.(task, chat, text);
  return { task, chat, hostId: null, watched: true };
}

/** The view a new bot opens in. */
function DefaultView() {
  return (
    <EyeButton
      detailed={useDefaultDetailedView()}
      onSwitch={setDefaultDetailedView}
    />
  );
}

/** Offered while the message is empty. Its room stays, so the field never moves. */
function Idea({ draftId, onPick }: { draftId: string; onPick: () => void }) {
  const empty = useLandingDraftStore((state) => {
    const row = state.drafts.find((draft) => draft.id === draftId);
    return row === undefined || isEmptyLandingDraftContent(row.content);
  });
  return (
    <View style={styles.idea}>
      {empty && (
        <Chip label="Start a factory" symbol="building.2" onPress={onPick} />
      )}
    </View>
  );
}

function TeamLine({ teamId }: { teamId: string | null }) {
  const slug = useAuthStore(
    (state) =>
      state.shareableTeams.find((team) => team.teamId === teamId)?.slug,
  );
  return slug === undefined ? null : (
    <AppText kind="footnote" tone="muted" style={styles.team}>
      {teamFirstChatLine(slug)}
    </AppText>
  );
}

function Where({
  computer,
  draftId,
  placement,
  folders,
  pick,
  starting,
  userId,
  guide,
}: {
  computer: ComputerClient;
  draftId: string;
  placement: Placement;
  folders: Folders;
  pick: NewSandboxPick | null;
  starting: boolean;
  userId: string | null;
  guide: boolean;
}) {
  const navigator = useNavigator();
  const [folderMiddle, setFolderMiddle] = useState(0);
  const { hostId, sleeping } = placement;
  const { primary, rows } = folders;
  const showFolders = () => {
    if (sleeping)
      return toast({ message: "Wake the sandbox to change its folders." });
    learnFirstRunStep(primary === null ? "folder" : "workspace");
    openFolders(navigator, folders);
  };
  const pickComputer = () => {
    if (starting)
      return toast({
        message: "Cancel the sandbox before choosing another computer.",
      });
    navigator.present({
      title: "Computer",
      detents: "half",
      render: () => (
        <HostOrNewPicker
          computer={computer}
          selected={hostId}
          inTask={NO_TASK}
          wakes="Sending the draft wakes this sandbox."
          chosen={pick?.choice ?? null}
          onPick={(next) => {
            dropNewSandbox(draftId);
            placement.pick(next);
            useLandingDraftStore
              .getState()
              .restoreDraftWorkspaceForHost(draftId, next);
          }}
          onChoose={(choice) => {
            if (userId !== null)
              keepNewSandbox(draftId, {
                userId,
                choice,
                requestId: null,
                hostId: null,
              });
          }}
        />
      ),
    });
  };
  return (
    <View>
      <View style={styles.chips}>
        {pick === null ? (
          <Chip
            label={placement.name}
            symbol={
              sleeping
                ? "moon.zzz"
                : placement.host?.kind === "sandbox"
                  ? "cloud"
                  : "desktopcomputer"
            }
            tone={placement.refusal === null ? undefined : "notice"}
            onPress={pickComputer}
          />
        ) : (
          <Chip
            label={newSandboxRowLabel(
              stageConfigurationCopy(pick.choice.configuration),
            )}
            symbol="cloud"
            onPress={pickComputer}
          />
        )}
        {pick === null && (
          <View
            onLayout={({ nativeEvent: { layout } }) =>
              setFolderMiddle(layout.x + layout.width / 2)
            }
          >
            {primary === null ? (
              <Chip
                label="Add folder"
                symbol="folder.badge.plus"
                onPress={showFolders}
              />
            ) : (
              <Chip
                label={[
                  primary.name,
                  primary.git ? primary.branch : null,
                  rows.length > 1 ? `+${rows.length - 1}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                symbol="folder"
                tone={
                  folders.blocked === null || sleeping ? undefined : "notice"
                }
                onPress={showFolders}
              />
            )}
          </View>
        )}
        <DraftsChip onPress={() => openStartDrafts(navigator)} />
      </View>
      {guide && pick === null && (
        <StartTip
          target="folder"
          draftId={draftId}
          hasFolder={primary !== null}
          arrow={folderMiddle}
          onAction={showFolders}
        />
      )}
    </View>
  );
}

function DraftsChip({ onPress }: { onPress: () => void }) {
  const count = useDraftCount();
  return (
    <Chip
      label={count === 0 ? "Drafts" : `Drafts ${count}`}
      symbol="square.stack.3d.up"
      onPress={onPress}
    />
  );
}

function Unanswered({
  computer,
  held,
  remote,
  onLanded,
}: {
  computer: ComputerClient;
  held: HeldLaunch;
  remote: Remote | null;
  onLanded: (landed: Landed) => void;
}) {
  const { launch, message } = held;
  const [busy, setBusy] = useState(false);
  const there = remote !== null && remote.hostId === launch.hostId;
  return (
    <View style={styles.held}>
      <AppText kind="body" numberOfLines={3}>
        {launch.request.epic.initialUserPrompt}
      </AppText>
      <AppText kind="footnote" tone="notice" accessibilityRole="alert">
        {there
          ? message
          : "Reconnect to the computer where you started the task."}
      </AppText>
      <PrimaryButton
        label="Retry"
        kind="secondary"
        busy={busy}
        disabled={!there}
        onPress={() => {
          if (remote === null) return;
          setBusy(true);
          void retryLaunch(computer, remote, launch)
            .then(
              (landed) => {
                if (landed !== null) onLanded(landed);
              },
              (error: unknown) => toast(refusalToast(error)),
            )
            .finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: {
    flexGrow: 1,
    width: "100%",
    maxWidth: 768,
    alignSelf: "center",
    alignItems: "stretch",
    paddingHorizontal: 16,
  },
  top: { height: 12 },
  hero: { justifyContent: "flex-end", paddingBottom: 24 },
  grow: { flexGrow: 1 },
  over: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 40,
  },
  idea: { minHeight: 30, justifyContent: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 8 },
  history: { flexDirection: "row", justifyContent: "center", paddingTop: 16 },
  team: { paddingHorizontal: 4, paddingTop: 8 },
  held: { gap: 8, paddingBottom: 8 },
});

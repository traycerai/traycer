import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import { sandboxAgentUnavailableLine } from "@/lib/sandboxes/sandbox-strings";
import { withoutDefaultAccount } from "@/stores/composer/composer-toolbar-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import type { ComposerMessage } from "../../chat/composer/Composer";
import { useRun, useSendBlock } from "../../chat/pickers/run";
import { endFirstRunGuide } from "../../onboarding/FirstRunTip";
import { toast } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { useHosts } from "../computers/placement";
import { openDraft } from "../drafts/open";
import { HeldMessages } from "../sandbox/HeldMessages";
import { useFolders } from "../workspace/folders";
import { isOnScreen, openLanded } from "./landed";
import { resumeStarts } from "./resume-starts";
import { deliver, stopStart, useSandboxStarts } from "./sandbox-starts";

/** How long an awake sandbox may take to offer its models and folders. */
const READY_MS = 60_000;
const ignore = () => undefined;

/**
 * Sends each message whose sandbox has come up, whatever page is open. It
 * draws nothing, and has to be mounted for as long as the app is signed in.
 */
export function SandboxSends() {
  const ids = useSandboxStarts(
    useShallow(({ running }) =>
      Object.values(running).flatMap((start) =>
        start?.client && start.message && !start.sending ? [start.draftId] : [],
      ),
    ),
  );
  useFailureNotices();
  const { computer } = useStage();
  useEffect(() => resumeStarts(computer), [computer]);
  return (
    <>
      {ids.map((id) => (
        <Ready key={id} draftId={id} />
      ))}
      <HeldMessages />
    </>
  );
}

/** Tells a person who left the page that their message did not go. */
function useFailureNotices() {
  const navigator = useNavigator();
  useEffect(
    () =>
      useSandboxStarts.subscribe(({ stopped }, before) => {
        for (const [draftId, reason] of Object.entries(stopped)) {
          if (reason === undefined || before.stopped[draftId] === reason)
            continue;
          if (isOnScreen(draftId)) continue;
          toast({
            message: reason,
            tone: "error",
            action: {
              label: "Open draft",
              onPress: () => {
                openDraft(draftId);
                navigator.home();
              },
            },
          });
        }
      }),
    [navigator],
  );
}

function Ready({ draftId }: { draftId: string }) {
  const start = useSandboxStarts(({ running }) => running[draftId]);
  return start?.client && start.message ? (
    <Send
      computer={start.computer}
      client={start.client}
      draftId={draftId}
      name={start.name}
      message={start.message}
    />
  ) : null;
}

function Send({
  computer,
  client,
  draftId,
  name,
  message,
}: {
  computer: ComputerClient;
  client: ComputerClient;
  draftId: string;
  name: string;
  message: ComposerMessage;
}) {
  const navigator = useNavigator();
  const { remote } = client;
  const hostId = remote?.hostId ?? null;
  const { hosts } = useHosts(computer);
  const host = hosts.find((option) => option.hostId === hostId) ?? null;
  const teamId =
    host === null ? null : (hostOptionTeamOwner(host)?.teamId ?? null);
  const folders = useFolders({ draftId, hostId, remote, computerName: name });
  const accountChosen = useLandingDraftStore(
    (state) =>
      state.drafts.find((row) => row.id === draftId)?.accountFollowsDefault ===
      false,
  );
  const run = useRun({
    computer: client,
    target: { kind: "new", epicId: null, draftKey: draftId },
    settings: message.settings,
    settingsPending: false,
    accountChosen,
    active: true,
    onSettings: ignore,
  });
  const block = useSendBlock(run);
  useStore(run.store);
  const settings = run.read();
  // The sandbox may not have the agent or model the person chose.
  const other =
    settings !== null &&
    (settings.harnessId !== message.settings.harnessId ||
      settings.model !== message.settings.model);
  const reason =
    host === null
      ? `Couldn't connect to ${name}. Try again in a moment.`
      : settings === null
        ? `Couldn't load the models of ${name}. Try again in a moment.`
        : other
          ? sandboxAgentUnavailableLine(message.settings.harnessId, name)
          : (block?.reason ??
            folders.blocked ??
            (folders.rows.some((row) => row.state === "loading")
              ? `Couldn't read the folders on ${name}. Try again in a moment.`
              : null));

  const last = useRef(reason);
  useEffect(() => {
    last.current = reason;
  }, [reason]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (last.current !== null) stopStart(draftId, last.current);
    }, READY_MS);
    return () => clearTimeout(timer);
  }, [draftId]);

  const servingHostId = computer.remote?.hostId ?? null;
  useEffect(() => {
    if (reason !== null || settings === null) return;
    const remembered = withoutDefaultAccount(settings, run.store.getState());
    void deliver(draftId, { settings, remembered }, teamId).then((landed) => {
      if (landed === null) return;
      endFirstRunGuide();
      openLanded(navigator, servingHostId, landed);
    });
  }, [reason, settings, run, draftId, teamId, navigator, servingHostId]);
  return null;
}

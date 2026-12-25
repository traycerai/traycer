import { hostCarriesChatPrivacyHierarchy } from "@/lib/chats/chat-privacy-hierarchy";
import {
  countOwnPrivateChats,
  deriveChatSharingDefaultOn,
} from "@/lib/chats/chat-sharing-ux";
import type { CloudChatVisibility } from "@traycer/protocol/host/epic/cloud-chat";
import { useState } from "react";
import { Alert } from "react-native";
import { call } from "../../../live/directory/rpc";
import { openTask } from "../../../live/directory/task";
import { AppText, Group, Row, toast } from "../../parts";
import { useStage, type TaskRef } from "../../shell/navigator";
import { useLoad } from "../files/load";
import type { Live } from "../read";
import { writeFailure } from "./failure";

const HINT =
  "Collaborators can view and clone your agents, but never act in them. Turning this off makes all of your agents on this task private, including future ones. You can override per agent from its row menu.";
const HIERARCHY_HINT =
  "Collaborators can view and clone your shared bots and threads, but never act in them. Turning this off makes your bots on this task private (including their threads and workers) and sets new bots private by default. You can override per bot or thread from its menu.";

interface Own {
  readonly privateCount: number;
  readonly sharedCount: number;
  /** Undefined from a server that does not say. */
  readonly sharingDefault: CloudChatVisibility | undefined;
  readonly on: boolean;
}

let sampleDefault: CloudChatVisibility = "private";

async function readOwn(source: Live | null, taskId: string): Promise<Own> {
  if (source === null)
    return {
      privateCount: 0,
      sharedCount: 0,
      sharingDefault: sampleDefault,
      on: sampleDefault === "task",
    };
  const { chats, sharingDefault } = await call(
    source,
    "epic.listCloudChats",
    { taskId },
    source.signal,
  );
  const own = chats.filter((chat) => chat.isOwnedByViewer);
  const privateCount = countOwnPrivateChats(own);
  return {
    privateCount,
    sharedCount: own.length - privateCount,
    sharingDefault,
    on:
      sharingDefault === undefined
        ? deriveChatSharingDefaultOn(own)
        : sharingDefault === "task",
  };
}

/** Chats that differ from the default, and the way to bring them in line. */
function exceptionOf({ sharingDefault, privateCount, sharedCount }: Own) {
  if (sharingDefault === undefined) return null;
  const count = sharingDefault === "task" ? privateCount : sharedCount;
  if (count === 0) return null;
  const agents =
    count === 1 ? "1 of your agents is" : `${count} of your agents are`;
  return sharingDefault === "task"
    ? { note: `${agents} private.`, action: "Share all" }
    : { note: `${agents} shared.`, action: "Make all private" };
}

function confirmText(to: CloudChatVisibility, privateCount: number) {
  if (to === "private")
    return {
      title: "Make your agents private?",
      detail:
        "This makes all of your agents on this task private, including future ones.",
      action: "Make private",
    };
  return {
    title: "Share your agents with this task?",
    detail:
      privateCount === 0
        ? "Collaborators will be able to view and clone future agents you create on this task, but never act in them."
        : `Collaborators will be able to view and clone ${privateCount} of your ${privateCount === 1 ? "agent" : "agents"}, but never act in them.`,
    action: "Share",
  };
}

/** Whether collaborators see the person's own bots and threads. */
export function MyAgents({
  remote,
  task,
}: {
  remote: Live | null;
  task: TaskRef;
}) {
  const { computer } = useStage();
  const served =
    remote === null ||
    remote.unaryVersion("epic.setChatSharingDefault") !== null;
  if (!served) return null;
  return (
    <Offered
      remote={remote}
      task={task}
      onChanged={() => {
        if (computer.remote !== null) openTask(computer, task.id).refresh();
      }}
    />
  );
}

function Offered({
  remote,
  task,
  onChanged,
}: {
  remote: Live | null;
  task: TaskRef;
  onChanged: () => void;
}) {
  const { result, reload } = useLoad({
    remote,
    subject: task.id,
    revision: 0,
    recent: null,
    load: (source) => readOwn(source, task.id),
  });
  const [busy, setBusy] = useState(false);
  const own = result.status === "ready" ? result.data : null;
  const hierarchy =
    remote !== null &&
    own?.sharingDefault !== undefined &&
    hostCarriesChatPrivacyHierarchy(
      remote.unaryVersion("epic.listCloudChats"),
      remote.unaryVersion("epic.setCloudChatVisibility"),
    );
  const exception = own === null ? null : exceptionOf(own);
  const disabled = own === null || busy;

  async function apply(to: CloudChatVisibility) {
    setBusy(true);
    try {
      if (remote === null) sampleDefault = to;
      else
        await call(
          remote,
          "epic.setChatSharingDefault",
          { taskId: task.id, defaultVisibility: to, applyToExisting: true },
          null,
        );
      onChanged();
      reload();
    } catch (error) {
      if (remote === null) return;
      const { unknown, message } = writeFailure(
        error,
        "epic.setChatSharingDefault",
        remote.hostId,
        "Couldn't update sharing.",
      );
      toast({ message, tone: "error" });
      if (unknown) reload();
    } finally {
      setBusy(false);
    }
  }
  function ask(to: CloudChatVisibility) {
    if (own === null) return;
    const { title, detail, action } = confirmText(to, own.privateCount);
    Alert.alert(title, detail, [
      { text: "Cancel", style: "cancel" },
      {
        text: action,
        style: to === "private" ? "destructive" : "default",
        onPress: () => void apply(to),
      },
    ]);
  }

  return (
    <Group footer={hierarchy ? HIERARCHY_HINT : HINT}>
      <Row
        title="Share my agents"
        subtitle={
          result.status === "error" ? "Couldn't load your agents." : undefined
        }
        disabled={disabled}
        toggle={{
          on: own?.on ?? false,
          onChange: (on) => ask(on ? "task" : "private"),
        }}
      />
      {exception !== null && (
        <Row
          title={exception.note}
          tone="muted"
          disabled={disabled}
          trailing={
            <AppText kind="body" tone="accent">
              {exception.action}
            </AppText>
          }
          onPress={() => ask(own?.sharingDefault ?? "private")}
        />
      )}
    </Group>
  );
}

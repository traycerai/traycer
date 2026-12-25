import { readConfigurationMembers } from "@traycer-clients/shared/environment/configuration-members";
import { useRef, useState } from "react";
import type { TeamRole } from "@/components/settings/members/types";
import {
  displayPersonName,
  taskMoveRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import type { ComputerClient, Task } from "../../../client";
import { readTeam } from "../../settings/account/members";
import { Cell, useCell } from "../../settings/machine/cell";
import { EmptyState, PrimaryButton } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, Row, SkeletonRows } from "../../shell/rows";
import { toast } from "../../shell/toast";
import { failureText, Refusal } from "../writes";
import { changeMove } from "./calls";
import { MoveRequest } from "./MoveRequest";
import type { TaskMoveTeam } from "./offer";
import { MovePage, Note } from "./parts";

const ROLES: Readonly<Record<TeamRole, string>> = {
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
};

interface Member {
  readonly userId: string;
  readonly label: string;
  readonly detail: string;
  readonly isSelf: boolean;
}

/** Asks a member of the team that owns the task to take it over. */
export function MoveToPerson({
  computer,
  task,
  team,
}: {
  computer: ComputerClient;
  task: Pick<Task, "id" | "title">;
  team: TaskMoveTeam;
}) {
  const go = useNavigator();
  const viewerId = computer.remote?.userId ?? null;
  const [members] = useState(
    () =>
      new Cell<readonly Member[]>(async () => {
        const { accountReads } = computer;
        if (accountReads === undefined)
          throw new Refusal("This is a sample. Nothing was changed.");
        const read = await readTeam((cursor) =>
          readConfigurationMembers(
            accountReads.cloud,
            team.environmentId,
            cursor,
            null,
          ),
        );
        return read.members
          .filter((member) => member.inviteState !== "pending")
          .map((member): Member => {
            const isSelf = member.userId === viewerId;
            const name = displayPersonName(member.displayName);
            const role = ROLES[member.effectiveRole];
            return {
              userId: member.userId,
              isSelf,
              label: isSelf
                ? name === null
                  ? "You"
                  : `You (${name})`
                : (name ?? "Team member"),
              detail: isSelf
                ? `${role} · Moves straight to your Personal review`
                : role,
            };
          })
          .sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
      }, null),
  );
  const { data, failed, refresh } = useCell(members);
  const [picked, setPicked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The same id for a repeated send to one person, so it asks them once.
  const sent = useRef<{ moveId: string; to: string } | null>(null);
  const chosen = data?.find((member) => member.userId === picked) ?? null;

  async function send(to: Member) {
    const moveId =
      sent.current?.to === to.userId
        ? sent.current.moveId
        : globalThis.crypto.randomUUID();
    sent.current = { moveId, to: to.userId };
    setSending(true);
    try {
      const answer = await changeMove(computer, {
        op: "request",
        body: { taskId: task.id, moveId, recipientUserId: to.userId },
      });
      if (answer.kind === "refused") {
        toast({
          tone: "error",
          message: taskMoveRefusalSentence(answer.code, team.name),
        });
        return;
      }
      const recipient =
        answer.move?.to.kind === "personal" ? answer.move.to.userId : to.userId;
      if (recipient === viewerId) {
        const asked = answer.move?.moveId ?? moveId;
        go.push({
          title: "Move request",
          render: () => (
            <MoveRequest computer={computer} taskId={task.id} moveId={asked} />
          ),
        });
        return;
      }
      const name =
        data?.find((member) => member.userId === recipient)?.label ?? "them";
      go.dismissAll();
      toast({ message: `Asked ${name} to take over “${task.title}”.` });
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn't send the request. Try again."),
      });
    } finally {
      setSending(false);
    }
  }
  return (
    <MovePage
      title={`Move “${task.title}” to a person`}
      body={`They have 7 days to accept and pick their computer. ${team.name} loses access once moved.`}
      buttons={
        <>
          <Note tone={undefined}>
            {chosen === null
              ? "Task stays editable until they accept."
              : chosen.isSelf
                ? "Moves straight to your Personal review."
                : `Task stays editable until ${chosen.label} accepts.`}
          </Note>
          <PrimaryButton
            label="Send request"
            busy={sending}
            disabled={chosen === null}
            onPress={() => chosen !== null && void send(chosen)}
          />
        </>
      }
    >
      {data !== null ? (
        <Group>
          {data.map((member) => (
            <Row
              key={member.userId}
              title={member.label}
              subtitle={member.detail}
              trailing={member.userId === picked ? "check" : undefined}
              onPress={() => setPicked(member.userId)}
            />
          ))}
        </Group>
      ) : failed ? (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Couldn’t load the members."
          action={{ label: "Try again", onPress: () => void refresh() }}
        />
      ) : (
        <Group>
          <SkeletonRows count={4} />
        </Group>
      )}
    </MovePage>
  );
}

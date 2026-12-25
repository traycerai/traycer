import type { EpicCollaboratorView } from "@/hooks/epics/use-epic-collaborators-query";
import { taskSharesOnlyWithTeam } from "@/lib/chats/chat-sharing-ux";
import {
  ASSIGNABLE_COLLABORATOR_ROLES,
  DEFAULT_COLLABORATOR_ROLE,
  EPIC_COLLABORATOR_ROLE_LABELS,
  roleChangeHasTarget,
} from "@/lib/epic-collaborator-roles";
import { formatGithubHandle } from "@/lib/epic-invites";
import { useRelativeTimestamp } from "@/lib/relative-time";
import {
  TASK_MOVING_MESSAGE,
  taskMoveFreezes,
} from "@/lib/task-move/task-move-progress";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { Image } from "expo-image";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import type { TaskLive } from "../../../live/directory/task";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  EmptyState,
  Group,
  MenuButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
  type MenuItem,
} from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { openTaskMove, useTaskMoveTargets } from "../../task/move";
import { moveIn, useMove } from "../../task/move/calls";
import { useTaskLive } from "../prs/owners";
import { labStress } from "../lab-stress";
import type { Source } from "../read";
import { useAccess, type AccessChange, type AccessMethod } from "./access";
import { writeFailure } from "./failure";
import { InviteCard } from "./InviteCard";
import { MyAgents } from "./MyAgents";
import {
  memberLabel,
  teamHint,
  teamRows,
  useShareableTeams,
  type TeamRow,
} from "./teams";

const LAST_OWNER = "Transfer ownership first.";
const FALLBACK: Record<AccessMethod, string> = {
  "epic.grantAccess": "Couldn't invite collaborators.",
  "epic.batchUpdateRoles": "Couldn't update role.",
  "epic.revokeCollaborator": "Couldn't remove collaborator.",
};
const roleOf = (live: TaskLive) => grantedRole(live.role);

export function Sharing({ remote, task }: Source) {
  const { computer } = useStage();
  const navigator = useNavigator();
  const access = useAccess(remote, task.id);
  const live = useTaskLive(task, roleOf);
  const role = remote === null ? "owner" : live;
  const own = useShareableTeams(computer, role === "owner");
  const targets = useTaskMoveTargets(computer, task.id);
  // The server takes no access change until the move ends.
  const moving = taskMoveFreezes(
    moveIn(useMove(computer, task.id, false).data),
  );
  const canManage = role === "owner" && !moving;
  /** The person or team a change is under way for. */
  const [pending, setPending] = useState<string | null>(null);

  const { view } = access;
  if (view === null || access.failed)
    return access.failed ? (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn't load collaborators"
        action={{ label: "Retry", onPress: access.refresh }}
      />
    ) : (
      <SkeletonRows count={4} />
    );

  const teamOnly = taskSharesOnlyWithTeam(view);
  const canShare = canManage && !teamOnly;
  const movable = new Set(targets.map(({ teamId }) => teamId));
  const teams = teamRows(view, own, canShare, movable);
  const { directUsers, ownerTeam } = view;
  const owners = directUsers.filter((person) => person.role === "owner").length;

  /** Opens the review of a move to a team. Null where it isn't offered. */
  function moveTo(teamId: string): (() => void) | null {
    const team = targets.find((target) => target.teamId === teamId);
    if (team === undefined) return null;
    return () =>
      openTaskMove(navigator, computer, {
        taskId: task.id,
        taskTitle: task.title,
        environmentId: team.environmentId,
        teamName: team.name,
      });
  }
  const makeTheirs =
    ownerTeam === null || ownerTeam.role === "owner"
      ? null
      : moveTo(ownerTeam.teamId);

  function onFailure(error: unknown, method: AccessMethod): boolean {
    const { unknown, message } = writeFailure(
      error,
      method,
      remote?.hostId ?? "sample",
      FALLBACK[method],
    );
    toast({ message, tone: "error" });
    if (unknown) access.refresh();
    return unknown;
  }
  async function change(subject: string, next: AccessChange, done: string) {
    setPending(subject);
    try {
      await access.change(next);
      toast({ message: done, tone: "success" });
    } catch (error) {
      onFailure(error, next.method);
    } finally {
      setPending(null);
    }
  }

  function personMenu(person: EpicCollaboratorView): readonly MenuItem[] {
    const { userId } = person;
    if (!canManage || userId === null) return [];
    if (person.role === "owner" && owners === 1)
      return [{ title: LAST_OWNER, disabled: true }];
    return [
      ...(roleChangeHasTarget(person.role)
        ? ASSIGNABLE_COLLABORATOR_ROLES.map((newRole) => ({
            title: `Make ${EPIC_COLLABORATOR_ROLE_LABELS[newRole]}`,
            symbol: "pencil" as const,
            onPress: () =>
              void change(
                person.key,
                {
                  method: "epic.batchUpdateRoles",
                  input: { changes: [{ userId, newRole }] },
                },
                "Role updated",
              ),
          }))
        : []),
      {
        title: "Remove",
        symbol: "person.badge.minus",
        destructive: true,
        onPress: () =>
          confirmRemoval(
            person.displayName,
            "They will immediately lose access to this task, and any open sessions they have will be closed.",
            () =>
              void change(
                person.key,
                {
                  method: "epic.revokeCollaborator",
                  input: { kind: "users", userId },
                },
                "Collaborator removed",
              ),
          ),
      },
    ];
  }
  function teamMenu({ key, teamId, name }: TeamRow): readonly MenuItem[] {
    if (!canManage) return [];
    return [
      {
        title: "Remove",
        symbol: "person.badge.minus",
        destructive: true,
        onPress: () =>
          confirmRemoval(
            name,
            "Everyone relying on this team grant will immediately lose access to this task.",
            () =>
              void change(
                key,
                {
                  method: "epic.revokeCollaborator",
                  input: { kind: "team", teamId },
                },
                "Team access removed",
              ),
          ),
      },
    ];
  }

  function shareWith({ key, teamId, name }: TeamRow) {
    void change(
      key,
      {
        method: "epic.grantAccess",
        input: { kind: "team", teamId, role: DEFAULT_COLLABORATOR_ROLE },
      },
      `Shared with ${name}`,
    );
  }

  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
      refreshControl={
        <RefreshControl
          refreshing={access.refreshing}
          onRefresh={access.refresh}
        />
      }
    >
      {moving && (
        <AppText kind="footnote" tone="notice" style={styles.moving}>
          {TASK_MOVING_MESSAGE}
        </AppText>
      )}
      {role !== null && !teamOnly && !moving && (
        <InviteCard
          collaborators={directUsers}
          change={access.change}
          onFailure={onFailure}
        />
      )}
      <Group
        title="People with access"
        footer={
          ownerTeam === null && directUsers.length === 0
            ? undefined
            : `${directUsers.length} ${directUsers.length === 1 ? "person has" : "people have"} direct access.`
        }
      >
        {ownerTeam !== null && (
          <Row
            key={ownerTeam.key}
            leading={
              <Face
                name={ownerTeam.teamName}
                url={
                  own.find(({ teamId }) => teamId === ownerTeam.teamId)
                    ?.avatarUrl ?? null
                }
              />
            }
            title={ownerTeam.teamName}
            subtitle={`Owner · ${memberLabel(ownerTeam.members.length)}`}
            value="Team"
          />
        )}
        {ownerTeam !== null && makeTheirs !== null && (
          <Row
            key="make-theirs"
            title={`Make it ${ownerTeam.teamName}’s task`}
            subtitle="You still own this task."
            tone="accent"
            onPress={makeTheirs}
          />
        )}
        {ownerTeam === null && directUsers.length === 0 && (
          <Row
            key="none"
            symbol="person.2"
            title="No direct collaborators yet."
            tone="muted"
          />
        )}
        {directUsers.map((person) => (
          <Row
            key={person.key}
            leading={<Face name={person.displayName} url={person.avatarUrl} />}
            title={person.displayName}
            subtitle={
              person.email || formatGithubHandle(person.handle) || undefined
            }
            trailing={
              <Access
                label={`Access for ${person.displayName}`}
                role={EPIC_COLLABORATOR_ROLE_LABELS[person.role]}
                items={personMenu(person)}
                busy={pending === person.key}
                locked={pending !== null}
              />
            }
          />
        ))}
      </Group>
      {teams.length > 0 && (
        <Group
          title="Teams"
          footer={teamHint(view.teams.length, canShare, movable.size > 0)}
        >
          {teams.map((team) => (
            <Row
              key={team.key}
              leading={<Face name={team.name} url={team.avatarUrl} />}
              title={team.name}
              subtitle={
                team.shared === null
                  ? "Not shared"
                  : memberLabel(team.shared.members)
              }
              trailing={
                team.shared !== null ? (
                  <Access
                    label={`Access for ${team.name}`}
                    role={EPIC_COLLABORATOR_ROLE_LABELS[team.shared.role]}
                    items={teamMenu(team)}
                    busy={pending === team.key}
                    locked={pending !== null}
                  />
                ) : pending === team.key ? (
                  <ActivityIndicator />
                ) : (
                  <Offers
                    share={canShare ? () => shareWith(team) : null}
                    move={moveTo(team.teamId)}
                    locked={pending !== null}
                  />
                )
              }
            />
          ))}
        </Group>
      )}
      {!teamOnly && <MyAgents remote={remote} task={task} />}
      {access.askedAt !== null && (remote !== null || labStress) && (
        <Updated at={access.askedAt} />
      )}
    </ScrollView>
  );
}

function confirmRemoval(name: string, detail: string, remove: () => void) {
  Alert.alert(`Remove ${name}?`, detail, [
    { text: "Cancel", style: "cancel" },
    { text: "Remove", style: "destructive", onPress: remove },
  ]);
}

/** What a person or team may do, with the menu that changes it. */
function Access({
  label,
  role,
  items,
  busy,
  locked,
}: {
  label: string;
  role: string;
  items: readonly MenuItem[];
  busy: boolean;
  locked: boolean;
}) {
  const { colors } = useAppearance();
  if (busy) return <ActivityIndicator />;
  const name = (
    <AppText kind="body" tone="muted">
      {role}
    </AppText>
  );
  if (items.length === 0 || locked) return name;
  return (
    <MenuButton items={items}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${role}`}
        style={styles.access}
      >
        {name}
        <Symbol name="chevron.up.chevron.down" size={12} color={colors.muted} />
      </View>
    </MenuButton>
  );
}

/** What can be done with a team that has no access yet. */
function Offers({
  share,
  move,
  locked,
}: {
  share: (() => void) | null;
  move: (() => void) | null;
  locked: boolean;
}) {
  const offers = [
    ...(share === null
      ? []
      : [
          {
            title: "Share",
            symbol: "person.badge.plus" as const,
            onPress: share,
          },
        ]),
    ...(move === null
      ? []
      : [
          {
            title: "Move here",
            symbol: "arrow.right.square" as const,
            onPress: move,
          },
        ]),
  ];
  if (locked || offers.length === 0) return null;
  if (offers.length === 1)
    return <Chip label={offers[0].title} onPress={offers[0].onPress} />;
  return (
    <MenuButton items={offers}>
      <Chip label="Add" symbol="chevron.down" />
    </MenuButton>
  );
}

const SIZE = 32;
function Face({ name, url }: { name: string; url: string | null }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible={false}
      style={[styles.face, { backgroundColor: colors.fill }]}
    >
      <AppText
        kind="footnote"
        tone="muted"
        weight="600"
        allowFontScaling={false}
      >
        {name.slice(0, 1).toUpperCase()}
      </AppText>
      {url !== null && (
        <Image
          source={{ uri: url, width: SIZE, height: SIZE }}
          cachePolicy="memory-disk"
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

function Updated({ at }: { at: number }) {
  return (
    <AppText kind="caption" tone="muted" style={styles.updated}>
      Updated {useRelativeTimestamp(at)}
    </AppText>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 8, paddingBottom: 40 },
  access: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
    paddingLeft: 12,
  },
  face: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  moving: { paddingHorizontal: 20, paddingBottom: 8 },
  updated: { textAlign: "center", marginTop: 20 },
});

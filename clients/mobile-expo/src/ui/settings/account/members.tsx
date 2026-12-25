import { useState } from "react";
import { Alert, Linking, Text, View } from "react-native";
import {
  readConfigurationMembers,
  readConfigurationRemovalPreview,
  type ConfigurationRemovalComputer,
  type ConfigurationRemovalPreview,
} from "@traycer-clients/shared/environment/configuration-members";
import type { EnvironmentMembersResponseV12 } from "@traycer/protocol/host/environment/contracts";
import {
  acceptedPeopleCount,
  addPlanOnDashboardLabel,
  CANNOT_RECALL_LABEL,
  demotionConfirmBody,
  demotionConfirmLabel,
  demotionConfirmTitle,
  DISMISS_LABEL,
  GAINED_EDITING_TAG,
  GIVER_UNKNOWN_LABEL,
  INVITE_FAILED,
  INVITE_LABEL,
  inviteDialogLead,
  inviteEmailLabel,
  inviteForbiddenRefusal,
  inviteRoleLabel,
  inviteRoleLine,
  inviteSeatCopy,
  inviteSeatsReadFailed,
  inviteSentBody,
  inviteSentLabel,
  isLastAdminMember,
  isRoleDemotion,
  LAST_ADMIN_REFUSAL,
  legacyRoleNotice,
  MANAGE_SEATS_LABEL,
  MEMBER_REMOVED_TOAST,
  MEMBER_UNLOADED,
  memberDetailLine,
  memberDisplayName,
  memberFirstName,
  memberGainedEditing,
  memberRemovedToastBody,
  memberRowTitle,
  membersCardTitle,
  membersHeaderLine,
  NONE,
  planRequiredRefusal,
  REMOVE_FAILED,
  REMOVE_FORBIDDEN_REFUSAL,
  REMOVE_LABEL,
  removeCannotRecall,
  removeComputersLabel,
  removeComputersStay,
  removeConfirmLabel,
  removePreviewFailed,
  removePreviewLead,
  removePreviewTitle,
  removeSharedSignInConsequence,
  removeWorkNow,
  removeWorkNowLabel,
  REVOKE_LABEL,
  revokeInviteLead,
  revokeInviteTitle,
  ROLE_LABELS,
  seatLimitRefusal,
  seeButNotChangeLine,
  SET_ROLE_FAILED,
  SET_ROLE_FORBIDDEN_REFUSAL,
  SHARED_SIGN_INS_LABEL,
} from "@/components/settings/members/copy";
import {
  seatsManagementPath,
  teamBillingPath,
} from "@/components/settings/members/dashboard-urls";
import type {
  MembersListMember,
  MemberWorkNow,
  TeamRole,
} from "@/components/settings/members/types";
import { useAppearance } from "../../appearance";
import type { AccountReads } from "../accountReads";
import { cloudCall } from "../cloud";
import {
  Choice,
  confirmDestructive,
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Pending,
  Row,
  rpc,
  useReading,
  type Remote,
} from "../controls";
import type { Environment } from "../environments";
import { useBarButtons, useSettings, type SettingsFrame } from "../frame";
import { CLAIM_LABEL, ClaimComputer } from "./claimComputer";
import { openMemberDetails } from "./memberDetails";
import { readTeamComputers, TeamComputersGroup } from "./teamComputers";

const roles: readonly TeamRole[] = ["admin", "editor", "viewer"];

interface Team {
  readonly members: readonly MembersListMember[];
  readonly legacyMembers: readonly string[];
  readonly legacyRoleNoticeSeenAt: number | null;
}

type MembersPage = Pick<
  EnvironmentMembersResponseV12,
  "members" | "legacyMembers" | "legacyRoleNoticeSeenAt" | "nextCursor"
>;

/** Every page of a team's members, in the server's order. */
export async function readTeam(
  read: (cursor: string | null) => Promise<MembersPage>,
): Promise<Team> {
  const first = await read(null);
  const members = [...first.members];
  const walked = new Set<string>();
  let cursor = first.nextCursor;
  while (cursor !== null && !walked.has(cursor)) {
    walked.add(cursor);
    const page = await read(cursor);
    members.push(...page.members);
    cursor = page.nextCursor;
  }
  return {
    members,
    legacyMembers: first.legacyMembers,
    legacyRoleNoticeSeenAt: first.legacyRoleNoticeSeenAt,
  };
}

const sample: Team = {
  legacyMembers: [],
  legacyRoleNoticeSeenAt: 1,
  members: (
    [
      ["Alex Rivera", "alex@example.com", "admin", "accepted"],
      ["Sam Lee", "sam@example.com", "editor", "accepted"],
      [null, null, "viewer", "pending"],
    ] as const
  ).map(([displayName, email, effectiveRole, inviteState], index) => ({
    userId: `sample-${index}`,
    displayName,
    email,
    effectiveRole,
    linkedPlan: false,
    inviteState,
    invitedAddress: inviteState === "pending" ? "jo@example.com" : null,
  })),
};

export function Members() {
  const { environments } = useSettings();
  const { selected } = environments;
  return selected?.kind === "team" ? (
    <TeamMembers key={selected.id} team={selected} />
  ) : (
    <Page>{null}</Page>
  );
}

function TeamMembers({ team }: { team: Environment }) {
  const frame = useSettings();
  const { account, remote } = frame;
  const { colors } = useAppearance();
  const reading = useReading(`members/${team.id}`, () =>
    account === null
      ? Promise.resolve(sample)
      : readTeam((cursor) =>
          readConfigurationMembers(account.cloud, team.id, cursor, null),
        ),
  );
  const computers = useReading(`team-computers/${team.id}`, () =>
    readTeamComputers(account, team.id),
  );
  const me = useReading(
    "account",
    account === null ? () => Promise.resolve(null) : account.user,
  );
  const userId = account === null ? "sample-0" : (me.data?.user.id ?? null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const data = reading.data;
  const members = data?.members ?? [];
  const role =
    members.find((member) => member.userId === userId)?.effectiveRole ??
    team.role;
  const admin = role === "admin";
  // The environment's label is its team's handle.
  const name = team.label;
  const dashboard = (path: string | null) =>
    path === null || account === null
      ? undefined
      : () => void Linking.openURL(`${account.platformUrl}${path}`);

  useBarButtons(
    "right",
    admin && data !== null
      ? [
          {
            label: INVITE_LABEL,
            symbol: "person.badge.plus",
            disabled: account === null,
            menu: null,
            onPress: () => {
              if (account !== null)
                frame.present({
                  title: `${INVITE_LABEL} to ${name}`,
                  detents: [0.65, 1],
                  body: (
                    <InviteSheet
                      frame={frame}
                      account={account}
                      team={team}
                      onSent={() => void reading.refresh()}
                    />
                  ),
                });
            },
          },
        ]
      : [],
  );

  async function writeRole(member: MembersListMember, next: TeamRole) {
    if (writing !== null) return;
    setRefusal(null);
    setWriting(member.userId);
    const outcome = await cloudCall(frame, "environment.members.setRole", {
      environmentId: team.id,
      userId: member.userId,
      role: next,
    }).then(
      (answer) => answer.outcome,
      () => "failed" as const,
    );
    setRefusal(
      outcome === "changed"
        ? null
        : outcome === "last_admin"
          ? LAST_ADMIN_REFUSAL
          : outcome === "plan_required"
            ? planRequiredRefusal(name)
            : outcome === "forbidden"
              ? SET_ROLE_FORBIDDEN_REFUSAL
              : SET_ROLE_FAILED,
    );
    await reading.refresh();
    setWriting(null);
  }

  // A demotion takes something away, so it asks; a promotion does not.
  function changeRole(member: MembersListMember, next: TeamRole) {
    if (!isRoleDemotion(member.effectiveRole, next)) {
      void writeRole(member, next);
      return;
    }
    const who = memberDisplayName(member);
    confirmDestructive({
      title: demotionConfirmTitle(who, name, next),
      message: demotionConfirmBody(who, name, member.effectiveRole, next),
      action: demotionConfirmLabel(next),
      onConfirm: () => void writeRole(member, next),
    });
  }

  async function remove(member: MembersListMember): Promise<string | null> {
    const outcome = await cloudCall(frame, "environment.members.remove", {
      environmentId: team.id,
      userId: member.userId,
    }).then(
      (answer) => answer.outcome,
      () => "failed" as const,
    );
    const said =
      outcome === "last_admin"
        ? LAST_ADMIN_REFUSAL
        : outcome === "plan_required"
          ? planRequiredRefusal(name)
          : outcome === "forbidden"
            ? REMOVE_FORBIDDEN_REFUSAL
            : outcome === "failed"
              ? REMOVE_FAILED
              : null;
    setRefusal(said);
    if (said === null) void reading.refresh();
    return said;
  }

  function revoke(member: MembersListMember) {
    confirmDestructive({
      title: revokeInviteTitle(),
      message: revokeInviteLead(
        member.invitedAddress ?? memberDisplayName(member),
        name,
      ),
      action: REVOKE_LABEL,
      onConfirm: () => {
        setWriting(member.userId);
        void remove(member).finally(() => setWriting(null));
      },
    });
  }

  if (data === null || (account !== null && me.data === null))
    return (
      <Page>
        <Note>{membersHeaderLine(name)}</Note>
        <Pending
          label={`${name}’s members`}
          reading={reading.data === null ? reading : me}
        />
      </Page>
    );
  const shown = admin
    ? members
    : members.filter((member) => member.inviteState !== "pending");
  const notice = admin && data.legacyRoleNoticeSeenAt === null && !dismissed;
  return (
    <Page refresh={() => Promise.all([reading.refresh(), computers.refresh()])}>
      <Note>{membersHeaderLine(name)}</Note>
      {!admin && role === "viewer" && <Note>{seeButNotChangeLine(name)}</Note>}
      {refusal !== null && (
        <Group>
          <Row label={refusal} symbol="exclamationmark.circle" />
          {refusal === planRequiredRefusal(name) && (
            <Row
              label={addPlanOnDashboardLabel()}
              onPress={dashboard(teamBillingPath(name))}
            />
          )}
        </Group>
      )}
      {notice && (
        <Group>
          <Row
            label={legacyRoleNotice(name, data.legacyMembers)}
            symbol="info.circle"
          />
          <Row
            label="Details"
            disabled={frame.account === null}
            onPress={() => openMemberDetails(frame, team.id, null)}
          />
          <Row
            label={DISMISS_LABEL}
            chevron={false}
            onPress={() => {
              setDismissed(true);
              cloudCall(frame, "environment.members.noticeSeen", {
                environmentId: team.id,
              }).catch(() => {
                setDismissed(false);
                Alert.alert("Couldn't dismiss that notice.");
              });
            }}
          />
        </Group>
      )}
      <Group title={membersCardTitle(name, acceptedPeopleCount(members))}>
        {shown.map((member) => {
          const self = member.userId === userId;
          const last = isLastAdminMember(members, member.userId);
          const pending = member.inviteState === "pending";
          const title = memberRowTitle(member, self);
          const detail = [
            memberDetailLine(member, {
              isSelf: self,
              isLastAdmin: last,
              viewerIsAdmin: admin,
            }),
            notice && memberGainedEditing(member, data.legacyMembers)
              ? GAINED_EDITING_TAG
              : "",
          ]
            .filter(Boolean)
            .join(" · ");
          const busy = writing === member.userId;
          return (
            <Row
              key={member.userId}
              label={title ?? MEMBER_UNLOADED}
              detail={detail}
              symbol={pending ? "envelope" : "person.crop.circle"}
              value={ROLE_LABELS[member.effectiveRole]}
              busy={busy}
              disabled={writing !== null && !busy}
              onPress={() =>
                frame.present({
                  title: memberDisplayName(member),
                  detents: [0.6, 1],
                  body: (
                    <MemberSheet
                      frame={frame}
                      member={member}
                      admin={admin}
                      last={last}
                      team={team}
                      onRole={(next) => {
                        frame.back();
                        changeRole(member, next);
                      }}
                      onRemove={() => remove(member)}
                      onRevoke={() => {
                        frame.back();
                        revoke(member);
                      }}
                      account={account}
                      remote={remote}
                    />
                  ),
                })
              }
            />
          );
        })}
      </Group>
      {account !== null && (
        <Text
          accessibilityRole="link"
          onPress={dashboard(seatsManagementPath(name))}
          style={{
            color: colors.accent,
            fontSize: 15,
            paddingHorizontal: 16,
            paddingVertical: 4,
          }}
        >
          {MANAGE_SEATS_LABEL}
        </Text>
      )}
      <TeamComputersGroup
        team={team}
        role={role}
        read={computers.data}
        refresh={computers.refresh}
      />
    </Page>
  );
}

function InviteSheet({
  frame,
  account,
  team,
  onSent,
}: {
  frame: SettingsFrame;
  account: AccountReads;
  team: Environment;
  onSent: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seats = useReading(`seats/${team.id}`, () =>
    cloudCall({ account, remote: null }, "environment.members.seats", {
      environmentId: team.id,
    }),
  );
  const address = email.trim();
  const ready = /^\S+@\S+\.\S+$/.test(address);
  async function send() {
    setBusy(true);
    setError(null);
    const answer = await cloudCall(frame, "environment.members.invite", {
      environmentId: team.id,
      email: address,
      role,
    }).then(
      ({ outcome }) => outcome,
      () => "failed" as const,
    );
    setBusy(false);
    if (answer === "sent") {
      onSent();
      frame.back();
      Alert.alert(inviteSentLabel(), inviteSentBody(address, team.label, role));
      return;
    }
    setError(
      answer === "forbidden"
        ? inviteForbiddenRefusal()
        : answer === "seat_limit"
          ? seatLimitRefusal()
          : INVITE_FAILED,
    );
  }
  const seatLine =
    seats.data === null ? null : inviteSeatCopy(seats.data.seats);
  return (
    <Page>
      <Note>{inviteDialogLead()}</Note>
      <Group footer={inviteRoleLine(role)}>
        <Field
          label={inviteEmailLabel()}
          value={email}
          onChange={setEmail}
          keyboard="email-address"
          autoFocus
          disabled={busy}
        />
        <Choice
          label={inviteRoleLabel()}
          options={roles}
          value={role}
          onChange={setRole}
          display={(value) => ROLE_LABELS[value]}
          disabled={busy}
        />
      </Group>
      {seatLine !== null && <Note>{seatLine}</Note>}
      {seats.failed && (
        <Group>
          <Row
            label={inviteSeatsReadFailed()}
            value="Retry"
            chevron={false}
            onPress={() => void seats.refresh()}
          />
        </Group>
      )}
      {error !== null && <ErrorLine>{error}</ErrorLine>}
      <MainButton
        label={INVITE_LABEL}
        busy={busy}
        disabled={!ready}
        onPress={() => void send()}
      />
    </Page>
  );
}

function ErrorLine({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityRole="alert"
      style={{ color: colors.error, fontSize: 13, paddingHorizontal: 16 }}
    >
      {children}
    </Text>
  );
}

function MemberSheet({
  frame,
  member,
  admin,
  last,
  team,
  account,
  remote,
  onRole,
  onRemove,
  onRevoke,
}: {
  frame: SettingsFrame;
  member: MembersListMember;
  admin: boolean;
  last: boolean;
  team: Environment;
  account: AccountReads | null;
  remote: Remote | null;
  onRole: (role: TeamRole) => void;
  onRemove: () => Promise<string | null>;
  onRevoke: () => void;
}) {
  const roleLabel = ROLE_LABELS[member.effectiveRole];
  const pending = member.inviteState === "pending";
  const removal = () => {
    if (account === null) return;
    frame.push({
      title: REMOVE_LABEL,
      body: (
        <RemovePage
          frame={frame}
          member={member}
          team={team}
          account={account}
          remote={remote}
          onRemove={onRemove}
        />
      ),
    });
  };
  return (
    <Page>
      <Group
        title={inviteRoleLabel()}
        footer={admin && last ? LAST_ADMIN_REFUSAL : undefined}
      >
        {admin && !last ? (
          roles.map((role) => (
            <Row
              key={role}
              label={ROLE_LABELS[role]}
              detail={inviteRoleLine(role)}
              checked={role === member.effectiveRole}
              chevron={false}
              disabled={account === null}
              onPress={
                role === member.effectiveRole ? undefined : () => onRole(role)
              }
            />
          ))
        ) : (
          <Row
            label={roleLabel}
            detail={inviteRoleLine(member.effectiveRole)}
          />
        )}
      </Group>
      <Group>
        <Row
          label="Details"
          symbol="info.circle"
          disabled={account === null}
          onPress={() =>
            openMemberDetails(frame, team.id, {
              userId: member.userId,
              roleLabel,
            })
          }
        />
        {admin && !last && (
          <Row
            label={pending ? REVOKE_LABEL : REMOVE_LABEL}
            destructive
            disabled={account === null}
            onPress={pending ? onRevoke : removal}
          />
        )}
      </Group>
    </Page>
  );
}

/** What a removal interrupts, read before the button works. */
function RemovePage({
  frame,
  member,
  team,
  account,
  remote,
  onRemove,
}: {
  frame: SettingsFrame;
  member: MembersListMember;
  team: Environment;
  account: AccountReads;
  remote: Remote | null;
  onRemove: () => Promise<string | null>;
}) {
  const who = memberDisplayName(member);
  const preview = useReading(`removal/${team.id}/${member.userId}`, () =>
    readConfigurationRemovalPreview(account.cloud, team.id, member.userId),
  );
  // Only a computer of this team can count the person's running work.
  const counted = useReading<MemberWorkNow | null>(
    `work/${team.id}/${member.userId}`,
    remote === null || frame.environments.bound?.id !== team.id
      ? null
      : async () => {
          const { activeTurns, terminals } = await rpc(
            remote,
            "environment.members.removePreview",
            { environmentId: team.id, userId: member.userId },
          );
          return activeTurns === null || terminals === null
            ? null
            : { activeTurns, terminals, hostName: frame.hostName };
        },
  );
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  return (
    <Page>
      <Note>
        {removePreviewTitle(who, member.email, team.label)}
        {"\n"}
        {removePreviewLead(who, team.label)}
      </Note>
      {preview.data !== null ? (
        <Consequences
          who={who}
          team={team.label}
          preview={preview.data}
          work={counted.data}
          claiming={busy}
          onClaim={(computer) =>
            frame.push({
              title: "Claim computer",
              body: (
                <ClaimComputer
                  frame={frame}
                  account={account}
                  environmentId={team.id}
                  computer={computer}
                  onClaimed={() => void preview.refresh()}
                />
              ),
            })
          }
        />
      ) : preview.failed ? (
        <Group>
          <Row
            label={removePreviewFailed(who)}
            value="Retry"
            chevron={false}
            onPress={() => void preview.refresh()}
          />
        </Group>
      ) : (
        <Pending label="what this interrupts" reading={preview} />
      )}
      {refusal !== null && <ErrorLine>{refusal}</ErrorLine>}
      <Group>
        <Row
          label={removeConfirmLabel(memberFirstName(member))}
          destructive
          busy={busy}
          disabled={preview.data === null || refusal !== null}
          onPress={() => {
            setBusy(true);
            void onRemove().then((said) => {
              setBusy(false);
              setRefusal(said);
              if (said !== null) return;
              // The confirmation is a page over the member's sheet.
              frame.back();
              frame.back();
              Alert.alert(
                MEMBER_REMOVED_TOAST,
                memberRemovedToastBody(who, team.label),
              );
            });
          }}
        />
      </Group>
    </Page>
  );
}

function Consequences({
  who,
  team,
  preview,
  work,
  claiming,
  onClaim,
}: {
  who: string;
  team: string;
  preview: ConfigurationRemovalPreview;
  work: MemberWorkNow | null;
  claiming: boolean;
  onClaim: (computer: ConfigurationRemovalComputer) => void;
}) {
  const { computers, sandboxesToRekey } = preview;
  const claimable = (rows: readonly ConfigurationRemovalComputer[]) =>
    rows.map((computer) => (
      <Row
        key={computer.hostId}
        label={computer.name ?? "Unnamed computer"}
        detail={CLAIM_LABEL}
        disabled={claiming}
        onPress={() => onClaim(computer)}
      />
    ));
  return (
    <View style={{ gap: 26 }}>
      <Group title={removeWorkNowLabel(who)}>
        <Row label={removeWorkNow(team, work)} />
      </Group>
      <Group title={SHARED_SIGN_INS_LABEL}>
        <Row label={removeSharedSignInConsequence(team, sandboxesToRekey)} />
      </Group>
      {computers !== null && (
        <Group
          title={removeComputersLabel(who)}
          footer={
            computers.given.length > 0 && computers.giverUnknown.length === 0
              ? removeComputersStay(team)
              : undefined
          }
        >
          {computers.given.length === 0 ? (
            <Row label={NONE} />
          ) : (
            claimable(computers.given)
          )}
        </Group>
      )}
      {computers !== null && computers.giverUnknown.length > 0 && (
        <Group title={GIVER_UNKNOWN_LABEL} footer={removeComputersStay(team)}>
          {claimable(computers.giverUnknown)}
        </Group>
      )}
      <Group title={CANNOT_RECALL_LABEL}>
        <Row
          label={removeCannotRecall(who, team, computers?.secretNames ?? [])}
        />
      </Group>
    </View>
  );
}

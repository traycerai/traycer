import { grantedRole } from "@traycer/protocol/common/permission-role";
import type {
  CollaboratorEntry,
  ListEpicCollaboratorsResponse,
  UserCollaborator,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useState } from "react";
import { Alert, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { Action, common, useAppearance } from "../appearance";
import { Bar, Detail, Empty, Heading, Note, Read, Row, Tool } from "./controls";
import { read, type Source } from "./read";

function samplePerson(
  name: string,
  role: "owner" | "editor",
): CollaboratorEntry {
  return {
    role,
    accessType: "direct",
    user: {
      userId: name,
      profile: { handle: name, email: "", displayName: name, avatarUrl: "" },
    },
    environmentId: null,
    grantedAt: Date.now(),
    grantedBy: "You",
  };
}

function label(person: UserCollaborator) {
  return (
    person.profile?.displayName ||
    person.profile?.handle ||
    person.profile?.email ||
    "Unknown person"
  );
}
export function Sharing({ remote, task }: Source) {
  const { colors } = useAppearance();
  const [selected, select] = useState<CollaboratorEntry | null>(null);
  const [people, setPeople] = useState<CollaboratorEntry[]>([]);
  const [invite, setInvite] = useState("");
  const [share, setShare] = useState(false);
  if (selected) {
    const { user, team } = selected;
    return (
      <Detail
        title={user ? label(user) : team?.teamName || "Access"}
        back={() => select(null)}
      >
        <ScrollView>
          {user && (
            <Row
              icon="user"
              label={label(user)}
              description={user.profile?.email || user.profile?.handle}
            />
          )}
          <Heading>
            {grantedRole(selected.role) === "owner" ? "Owner" : "Editor"}
          </Heading>
          <Note>Added {new Date(selected.grantedAt).toLocaleDateString()}</Note>
          {team && (
            <>
              <Heading>Members</Heading>
              {team.teamMembers.map((person) => (
                <Row key={person.userId} icon="user" label={label(person)} />
              ))}
            </>
          )}
          {remote === null && people.includes(selected) && (
            <Action
              label="Remove access"
              onPress={() => {
                setPeople(people.filter((p) => p !== selected));
                select(null);
              }}
            />
          )}
        </ScrollView>
      </Detail>
    );
  }
  return (
    <Read<ListEpicCollaboratorsResponse>
      remote={remote}
      load={async (source) =>
        source
          ? read(source, "epic.listCollaborators", { epicId: task.id })
          : {
              collaboratorsAvailable: true,
              collaborators: [
                samplePerson("You", "owner"),
                samplePerson("Sam", "editor"),
              ],
            }
      }
    >
      {(result, refresh) => {
        const rows = [...result.collaborators, ...people];
        const persons = rows.filter((c) => c.user || c.environmentId);
        const teams = rows.filter((c) => c.team && !c.environmentId);
        function personRow(entry: CollaboratorEntry) {
          const { user, team } = entry;
          const role = grantedRole(entry.role);
          if (!role) return null;
          return (
            <Row
              key={JSON.stringify([
                user?.userId,
                team?.teamId,
                entry.accessType,
              ])}
              icon={user ? "user" : "users"}
              label={user ? label(user) : team?.teamName || "Team"}
              description={user?.profile?.email || undefined}
              tail={
                <Text style={{ color: colors.muted }}>
                  {role === "owner" ? "Owner" : "Editor"}
                </Text>
              }
              onPress={() => select(entry)}
            />
          );
        }
        function add() {
          const name = invite.trim();
          if (!name || persons.some((p) => p.user?.userId === name)) return;
          setPeople([...people, samplePerson(name, "editor")]);
          setInvite("");
        }
        return (
          <ScrollView keyboardShouldPersistTaps="handled">
            <Bar>
              <View style={common.fill}>
                <Note>
                  {remote
                    ? "Manage access on your computer."
                    : "Sample invites stay on this phone."}
                </Note>
              </View>
              <Tool
                icon="refresh-cw"
                label="Refresh collaborators"
                onPress={refresh}
              />
            </Bar>
            {!remote && (
              <Bar>
                <TextInput
                  style={[common.fill, { padding: 12, color: colors.text }]}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={invite}
                  onChangeText={setInvite}
                  onSubmitEditing={add}
                  accessibilityLabel="Enter email or GitHub handle"
                  placeholderTextColor={colors.muted}
                  placeholder="Enter email or GitHub handle"
                />
                <Action label="Invite" onPress={add} />
              </Bar>
            )}
            <Heading>People with access</Heading>
            {result.collaboratorsAvailable ? (
              persons.map(personRow)
            ) : (
              <Empty text="Collaborators unavailable." retry={refresh} />
            )}
            {teams.length > 0 && (
              <>
                <Heading>Teams</Heading>
                {teams.map(personRow)}
              </>
            )}
            <Read
              remote={remote}
              load={async (source) => {
                if (!source) return false;
                const { chats } = await read(source, "epic.listCloudChats", {
                  taskId: task.id,
                });
                return chats.some(
                  (c) => c.isOwnedByViewer && c.visibility === "task",
                );
              }}
            >
              {(shared) => (
                <Row
                  icon="users"
                  label="Share my agents"
                  description="Collaborators can view and clone your agents."
                  tail={
                    <Switch
                      accessibilityLabel="Share my agents"
                      disabled={remote !== null}
                      value={remote ? shared : share}
                      onValueChange={(value) => {
                        if (remote) return;
                        Alert.alert(
                          value
                            ? "Share my agents?"
                            : "Make my agents private?",
                          "This changes only the sample.",
                          [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: value ? "Share" : "Make private",
                              onPress: () => setShare(value),
                            },
                          ],
                        );
                      }}
                    />
                  }
                />
              )}
            </Read>
          </ScrollView>
        );
      }}
    </Read>
  );
}

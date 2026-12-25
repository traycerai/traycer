import type { EpicCollaboratorsView } from "@/hooks/epics/use-epic-collaborators-query";
import { DEFAULT_COLLABORATOR_ROLE } from "@/lib/epic-collaborator-roles";
import {
  formatInviteLabel,
  inviteKey,
  parseInviteIdentifier,
  validateInviteInput,
  type QueuedInvite,
} from "@/lib/epic-invites";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { type, useAppearance } from "../../appearance";
import { AppText, Group, IconButton, PrimaryButton, toast } from "../../parts";
import type { AccessChange } from "./access";
import { sendInvites } from "./invites";

function people(count: number) {
  return count === 1 ? "1 person" : `${count} people`;
}

/** Collects people, then invites them all as editors. */
export function InviteCard({
  collaborators,
  change,
  onFailure,
}: {
  collaborators: EpicCollaboratorsView["directUsers"];
  change: (next: AccessChange) => Promise<EpicCollaboratorsView>;
  onFailure: (error: unknown, method: AccessChange["method"]) => boolean;
}) {
  const { colors } = useAppearance();
  const [text, setText] = useState("");
  const [queue, setQueue] = useState<readonly QueuedInvite[]>([]);
  const [busy, setBusy] = useState(false);
  const parsed = parseInviteIdentifier(text);
  const { inputError, canAddInvite } = validateInviteInput({
    parsedInvite: parsed,
    queuedInvites: queue,
    isInvitePending: busy,
  });
  const handles = queue.some(
    ({ identifierType }) => identifierType === "github_handle",
  );

  function add() {
    if (!canAddInvite || parsed === null) return;
    setQueue([...queue, { ...parsed, role: DEFAULT_COLLABORATOR_ROLE }]);
    setText("");
  }
  async function send() {
    setBusy(true);
    const { sent, invited, updated, failed } = await sendInvites({
      queue,
      people: collaborators,
      change,
      onFailure,
    });
    setBusy(false);
    setQueue((held) => held.filter((invite) => !sent.has(inviteKey(invite))));
    if (failed.length > 0) {
      toast({
        message: `Couldn't invite ${failed.map(formatInviteLabel).join(", ")}`,
        tone: "error",
      });
      return;
    }
    const done = [
      ...(invited.length > 0 ? [`Invited ${people(invited.length)}`] : []),
      ...updated.map(
        (invite) => `Role updated for ${formatInviteLabel(invite)}`,
      ),
    ];
    if (done.length > 0) toast({ message: done.join(". "), tone: "success" });
  }

  return (
    <>
      <Group
        title="Invite"
        footer={
          inputError ??
          (handles
            ? "GitHub handle invites may not receive an email notification."
            : undefined)
        }
      >
        <View key="field" style={styles.field}>
          <TextInput
            accessibilityLabel="Email or GitHub handle"
            autoCapitalize="none"
            autoComplete="email"
            autoCorrect={false}
            editable={!busy}
            keyboardType="email-address"
            placeholder="Enter email or GitHub handle"
            placeholderTextColor={colors.muted}
            returnKeyType="done"
            submitBehavior="submit"
            value={text}
            onChangeText={setText}
            onSubmitEditing={add}
            style={[type.body, styles.input, { color: colors.text }]}
          />
          <IconButton
            symbol="plus.circle.fill"
            label="Add"
            tone="accent"
            disabled={!canAddInvite}
            onPress={add}
          />
        </View>
        {queue.map((invite) => {
          const label = formatInviteLabel(invite);
          return (
            <View key={inviteKey(invite)} style={styles.queued}>
              <AppText kind="body" numberOfLines={1} style={styles.input}>
                {label}
              </AppText>
              <IconButton
                symbol="xmark"
                label={`Remove ${label} from queue`}
                tone="muted"
                disabled={busy}
                onPress={() =>
                  setQueue(queue.filter((each) => each !== invite))
                }
              />
            </View>
          );
        })}
      </Group>
      {queue.length > 0 && (
        <PrimaryButton
          label={`Invite ${people(queue.length)}`}
          busy={busy}
          onPress={() => void send()}
          style={styles.send}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", paddingLeft: 16 },
  queued: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    minHeight: 44,
  },
  input: { flex: 1, paddingVertical: 12 },
  send: { marginHorizontal: 16, marginTop: 12 },
});

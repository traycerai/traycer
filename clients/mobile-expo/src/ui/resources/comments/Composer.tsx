import { filterCollaborators } from "@/components/comments/mention-utils";
import type { MentionCollaborator } from "@/hooks/comments/use-mention-collaborators";
import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { common, type as textStyles, useAppearance } from "../../appearance";
import { AppText, haptic, IconButton } from "../../parts";
import { NEW_COMMENT, type CommentDraft } from "./content";
import { useMentionable } from "./people";

/** The words a comment is on, as they were when it was written. */
export function Quote({ children }: { children: string }) {
  const { colors } = useAppearance();
  if (children === "") return null;
  return (
    <View style={[styles.quote, { borderLeftColor: colors.border }]}>
      <AppText kind="subhead" tone="muted" numberOfLines={4}>
        {children}
      </AppText>
    </View>
  );
}

/** The name being typed after an @, up to the caret. */
const NAMING = /(?:^|\s)@([^\s@]*)$/;
const MOST_NAMES = 4;

/** A growing text field with a send button. An @ offers the task's people. */
export function CommentField({
  taskId,
  placeholder,
  initial,
  autoFocus,
  busy,
  onSubmit,
}: {
  taskId: string;
  placeholder: string;
  initial: CommentDraft;
  autoFocus: boolean;
  busy: boolean;
  /** Resolves `true` when the comment was taken, which empties the field. */
  onSubmit: (draft: CommentDraft) => Promise<boolean>;
}) {
  const { colors } = useAppearance();
  const everyone = useMentionable(taskId);
  const [draft, setDraft] = useState(initial);
  const [caret, setCaret] = useState(initial.text.length);
  const { text } = draft;
  const empty = text.trim() === "";
  const naming = NAMING.exec(text.slice(0, caret));
  const names =
    naming === null
      ? []
      : filterCollaborators(everyone, naming[1], { maxResults: MOST_NAMES });

  function name({ userId, displayName, email }: MentionCollaborator): void {
    const label = displayName || email;
    const start = text.slice(0, caret).lastIndexOf("@");
    const before = `${text.slice(0, start)}@${label} `;
    haptic("selection");
    setDraft({
      ...draft,
      text: before + text.slice(caret).replace(/^ /, ""),
      people: [...draft.people, { id: userId, label }],
    });
    setCaret(before.length);
  }

  return (
    <View style={styles.composer}>
      {names.map((person) => (
        <Pressable
          key={person.userId}
          accessibilityRole="button"
          accessibilityLabel={`Mention ${person.displayName || person.email}`}
          onPress={() => name(person)}
          style={({ pressed }) => [styles.name, pressed && common.pressed]}
        >
          <AppText kind="subhead" weight="600" numberOfLines={1}>
            {person.displayName || person.email}
          </AppText>
          {person.displayName !== "" && (
            <AppText
              kind="footnote"
              tone="muted"
              numberOfLines={1}
              style={styles.address}
            >
              {person.email}
            </AppText>
          )}
        </Pressable>
      ))}
      <View style={[styles.field, { backgroundColor: colors.fill }]}>
        <TextInput
          accessibilityLabel={placeholder}
          autoFocus={autoFocus}
          editable={!busy}
          multiline
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          value={text}
          onChangeText={(next) => {
            // The caret moves with the end of what was typed.
            setCaret(Math.max(0, caret + next.length - text.length));
            setDraft({ ...draft, text: next });
          }}
          onSelectionChange={({ nativeEvent }) =>
            setCaret(nativeEvent.selection.end)
          }
          style={[textStyles.body, styles.input, { color: colors.text }]}
        />
        <IconButton
          symbol="arrow.up.circle.fill"
          label="Send"
          size={28}
          disabled={empty || busy}
          onPress={() =>
            void onSubmit(draft).then((taken) => {
              if (taken) setDraft(NEW_COMMENT);
            })
          }
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  quote: { borderLeftWidth: 3, paddingLeft: 10 },
  composer: { gap: 4 },
  name: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
  },
  address: { flexShrink: 1 },
  field: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderRadius: 22,
    borderCurve: "continuous",
    paddingLeft: 16,
  },
  input: { flex: 1, maxHeight: 160, paddingTop: 11, paddingBottom: 11 },
});

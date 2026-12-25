import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { AppText, Chip, haptic } from "../../parts";
import type { NewSandboxPick } from "../computers/new-sandbox";

/**
 * The choices that were answered or have started once. A start that fails must
 * not begin again at the next letter.
 */
const settled = new WeakSet<NewSandboxPick["choice"]>();

/** Only a personal sandbox that nothing has asked for yet starts by typing. */
export function startsByTyping(pick: NewSandboxPick): boolean {
  return (
    pick.requestId === null && pick.choice.configuration.kind === "personal"
  );
}

/**
 * Starts a draft's new sandbox at the first typed letter, once the person has
 * turned that on, and offers it until then. `children` stands in its place
 * while there is nothing to ask.
 */
export function AutoStart({
  draftId,
  pick,
  onStart,
  children,
}: {
  draftId: string;
  pick: NewSandboxPick;
  onStart: () => void;
  children: ReactNode;
}) {
  const { userId, choice } = pick;
  const automatic = useSandboxShapeMemoryStore(
    ({ autoStartByUser }) => autoStartByUser[userId] === true,
  );
  const setAutoStart = useSandboxShapeMemoryStore(
    (state) => state.setAutoStart,
  );
  const [asked, setAsked] = useState<NewSandboxPick["choice"] | null>(null);
  const answer = (start: boolean) => {
    settled.add(choice);
    setAsked(null);
    if (start) onStart();
  };
  const noteEdit = useEffectEvent(() => {
    if (settled.has(choice)) return;
    if (automatic) answer(true);
    else setAsked(choice);
  });
  useEffect(() => {
    const contentOf = () =>
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.content;
    let last = contentOf();
    return useLandingDraftStore.subscribe(() => {
      const next = contentOf();
      if (next === last) return;
      last = next;
      // A draft also changes when another device edits it.
      if (
        Keyboard.isVisible() &&
        next !== undefined &&
        !isEmptyLandingDraftContent(next)
      )
        noteEdit();
    });
  }, [draftId]);

  const press = (start: boolean) => {
    haptic("tap");
    answer(start);
  };
  if (automatic)
    return (
      <View style={styles.offer}>
        {settled.has(choice) ? (
          children
        ) : (
          <AppText kind="footnote" tone="muted">
            Typing starts a personal sandbox and uses your credits.
          </AppText>
        )}
        <View style={styles.actions}>
          <Chip
            label="Turn off automatic startup"
            onPress={() => {
              setAutoStart(userId, false);
              press(false);
            }}
          />
        </View>
      </View>
    );
  if (asked !== choice) return children;
  return (
    <View style={styles.offer}>
      <AppText kind="footnote" tone="muted">
        Start a sandbox for models and commands?
      </AppText>
      <View style={styles.actions}>
        <Chip label="Start once" onPress={() => press(true)} />
        <Chip
          label="Always start when I type"
          onPress={() => {
            setAutoStart(userId, true);
            press(true);
          }}
        />
        <Chip label="Not now" onPress={() => press(false)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  offer: { gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});

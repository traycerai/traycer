import type { JsonContent } from "@traycer/protocol/common/registry";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { hasImage } from "../../../native/clipboard";
import { type as text, useAppearance } from "../../appearance";
import { pastedImage, type Picked } from "../../chat/composer/attach";
import { Group, PrimaryButton, Row, toast } from "../../parts";
import { copyText } from "../files/share";
import { nodeText } from "./document/node";
import { choosePicture } from "./useAddPicture";

/** Some words of one part of a document. */
export interface Passage {
  readonly node: JsonContent;
  readonly from: number;
  readonly to: number;
  readonly quote: string;
}

/**
 * One part of a document with what can be done to it. Selecting some of its
 * words narrows that to them.
 */
export function PassageSheet({
  node,
  onComment,
  onSend,
  change,
}: {
  node: JsonContent;
  onComment: (passage: Passage) => void;
  onSend: (passage: Passage) => void;
  /** `null` when the document cannot be changed here. */
  change: {
    /** `null` for a part that is not text. */
    readonly onEdit: (() => void) | null;
    readonly onAdd: () => void;
    /** `null` when this computer takes no pictures. */
    readonly onPicture: ((picked: Picked) => void) | null;
    readonly onRemove: () => void;
  } | null;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const words = useMemo(() => nodeText(node), [node]);
  const [range, setRange] = useState({ start: 0, end: 0 });
  const part = range.end > range.start;
  const from = part ? range.start : 0;
  const to = part ? range.end : words.length;
  const passage = { node, from, to, quote: words.slice(from, to) };
  const worded = words.trim() !== "";
  return (
    <View style={{ paddingBottom: Math.max(bottom, 16) }}>
      {worded && (
        <>
          <ScrollView style={styles.words}>
            <TextInput
              accessibilityLabel="Passage"
              multiline
              editable={false}
              scrollEnabled={false}
              value={words}
              onSelectionChange={({ nativeEvent }) =>
                setRange(nativeEvent.selection)
              }
              style={[text.body, styles.text, { color: colors.text }]}
            />
          </ScrollView>
          <View style={styles.main}>
            <PrimaryButton
              label={part ? "Comment on selection" : "Comment"}
              symbol="plus.bubble"
              onPress={() => onComment(passage)}
            />
          </View>
        </>
      )}
      {change !== null && (
        <Group>
          {change.onEdit !== null && (
            <Row title="Edit" symbol="pencil" onPress={change.onEdit} />
          )}
          <Row title="Add text below" symbol="plus" onPress={change.onAdd} />
          {change.onPicture !== null && (
            <PictureRows onPicture={change.onPicture} />
          )}
          <Row
            title="Remove"
            symbol="trash"
            tone="error"
            onPress={change.onRemove}
          />
        </Group>
      )}
      {worded && (
        <Group>
          <Row
            title="Send to chat"
            symbol="arrowshape.turn.up.right"
            onPress={() => onSend(passage)}
          />
          <Row
            title="Copy"
            symbol="doc.on.doc"
            onPress={() => void copyText(passage.quote, "Copied")}
          />
        </Group>
      )}
    </View>
  );
}

/** The sheet stays open behind the photo library, so closing that keeps it. */
function PictureRows({ onPicture }: { onPicture: (picked: Picked) => void }) {
  const [pastes, setPastes] = useState(false);
  useEffect(() => {
    void hasImage().then(setPastes, () => setPastes(false));
  }, []);
  async function add(pick: () => Promise<Picked | null>): Promise<void> {
    try {
      const picked = await pick();
      if (picked !== null) onPicture(picked);
    } catch {
      toast({ message: "Couldn’t read this image.", tone: "error" });
    }
  }
  return (
    <>
      <Row
        title="Add image below"
        symbol="photo"
        onPress={() => void add(choosePicture)}
      />
      {pastes && (
        <Row
          title="Paste image below"
          symbol="doc.on.clipboard"
          onPress={() => void add(async () => (await pastedImage())[0] ?? null)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  words: { maxHeight: 260, marginHorizontal: 20, marginTop: 8 },
  text: { paddingTop: 0, paddingBottom: 0 },
  main: { paddingHorizontal: 20, paddingVertical: 14 },
});

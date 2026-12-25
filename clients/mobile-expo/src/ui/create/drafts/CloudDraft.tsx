import type { JsonContent } from "@traycer/protocol/common/registry";
import { setStringAsync } from "expo-clipboard";
import { useEffect, useMemo, useState } from "react";
import { AppState, ScrollView, StyleSheet, View } from "react-native";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import type { PoolDraftRow } from "@/lib/drafts/pool-drafts";
import type { ComputerClient } from "../../../client";
import { AttachmentStrip } from "../../chat/composer/AttachmentStrip";
import { ReplyStrip } from "../../chat/composer/Composer";
import type { DraftDocument } from "../../chat/composer/document";
import { Field } from "../../chat/composer/field";
import { MessageInput, usePromptText } from "../../chat/composer/MessageInput";
import { toast } from "../../parts";
import { useBar } from "../../shell/bar";
import { useStage } from "../../shell/navigator";
import { type Autosave, createAutosave } from "./autosave";
import {
  refreshCloudDrafts,
  saveCloudDraft,
  useCloudDraftEditable,
} from "./cloud";
import { DraftWords } from "./DraftWords";

export function copyDraft(content: JsonContent): void {
  void setStringAsync(extractPlainTextFromComposerJSONContent(content)).then(
    () => toast({ message: "Copied", tone: "success" }),
    () => toast({ message: "Could not copy text", tone: "error" }),
  );
}

/**
 * A draft whose computer is offline. Typing saves by itself to Traycer cloud,
 * and there is no Send. Where that computer would not take the edit, or a save
 * was refused, the text can only be read and copied.
 */
export function CloudDraft({
  row,
  source,
}: {
  row: PoolDraftRow;
  source: string | null;
}) {
  const { computer } = useStage();
  const [edit] = useState(() => new Edit(row));
  const [refused, setRefused] = useState(false);
  const editable = useCloudDraftEditable(computer, row) && !refused;
  useEffect(
    () => (editable ? edit.keep(computer, () => setRefused(true)) : undefined),
    [edit, editable, computer],
  );
  useBar({
    title: source ?? "Draft",
    right: [
      {
        label: "Copy draft",
        symbol: "doc.on.doc",
        onPress: () => copyDraft(edit.content()),
      },
    ],
  });
  const text = usePromptText();
  const left = useMemo(
    () => (refused ? edit.content() : row.content),
    [refused, edit, row],
  );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {editable ? (
        <>
          <ReplyStrip field={edit.field} />
          <AttachmentStrip
            field={edit.field}
            remote={computer.pool()}
            lost={NOTHING_LOST}
          />
          <MessageInput
            ref={null}
            field={edit.field}
            text={text}
            label="Draft"
            placeholder=""
            editable
            expanded
            scrolls={false}
            sideRoom={NO_ROOM}
            onFocus={nothing}
            onBlur={nothing}
            onContentHeight={nothing}
          />
        </>
      ) : (
        <View style={styles.words}>
          <DraftWords
            content={left}
            fallback={row.preview}
            lines={null}
            ink={null}
          />
        </View>
      )}
    </ScrollView>
  );
}

/** One open draft's text, and the saves of it. */
class Edit {
  readonly field: Field;
  private readonly first: DraftDocument;
  private autosave: Autosave | null = null;

  constructor(private readonly row: PoolDraftRow) {
    this.field = new Field(`cloud:${row.id}`, {
      read: () => row.content,
      write: (content) => this.autosave?.change(content),
      clear: nothing,
      onReplaced: () => nothing,
    });
    this.first = this.field.read();
  }

  content(): JsonContent {
    return this.field.read() === this.first
      ? this.row.content
      : this.field.content();
  }

  /** Saves what is typed until the returned function runs. */
  keep(computer: ComputerClient, refuse: () => void): () => void {
    const { remote } = computer;
    if (remote === null) return nothing;
    const autosave = createAutosave({
      signIn: remote.signal,
      save: (content) => saveCloudDraft(computer, this.row, content),
      refuse,
      done: () => refreshCloudDrafts(computer),
    });
    this.autosave = autosave;
    const unmount = this.field.mount();
    const leaving = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      this.field.flush();
      autosave.flush();
    });
    return () => {
      leaving.remove();
      unmount();
      this.autosave = null;
      autosave.close();
    };
  }
}

const NOTHING_LOST: ReadonlySet<string> = new Set();
const NO_ROOM = { left: 0, right: 0 };
const nothing = () => undefined;

const styles = StyleSheet.create({
  words: { paddingHorizontal: 16, paddingVertical: 13, gap: 8 },
});

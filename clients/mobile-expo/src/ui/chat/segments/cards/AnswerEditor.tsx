import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useStage } from "../../../shell/navigator";
import type { DraftPort } from "../../composer/draft-port";
import { Field } from "../../composer/field";
import {
  type InputHandle,
  MessageInput,
  usePromptText,
} from "../../composer/MessageInput";
import { WordMenu } from "../../composer/WordMenu";
import { useChatRoots } from "../../folders/gate";
import { useTranscript } from "../context";
import { useCardControl, useCardField } from "./clearance";
import { useCardColors } from "./kit";
import { useSession } from "./session";

const TALLEST = 156;
const MENU_HEIGHT = 230;
const noRoom = { left: 0, right: 0 };

function plainContent(text: string): JsonContent {
  return {
    type: "doc",
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: line === "" ? [] : [{ type: "text", text: line }],
    })),
  };
}

/** The card's own draft is the only copy of an answer. */
function portOf(content: JsonContent): DraftPort {
  return {
    read: () => content,
    write: () => undefined,
    clear: () => undefined,
    onReplaced: () => () => undefined,
  };
}

/** A typed answer, which can mention files, chats and people as a message can. */
export function AnswerEditor({
  id,
  label,
  text,
  content,
  placeholder,
  disabled,
  autoFocus,
  change,
}: {
  id: string;
  label: string;
  text: string;
  /** What was typed with its mentions, or `null` before anything was. */
  content: JsonContent | null;
  placeholder: string;
  disabled: boolean;
  autoFocus: boolean;
  change: (content: JsonContent, text: string) => void;
}) {
  const colors = useCardColors();
  const { chat, computer, taskId } = useTranscript();
  const { task } = useStage();
  const roots = useChatRoots(useSession());
  const prompt = usePromptText();
  const [field] = useState(
    () => new Field(`answer:${id}`, portOf(content ?? plainContent(text))),
  );
  const input = useRef<InputHandle>(null);
  const control = useCardControl();
  const { focused, onFocus, onBlur } = useCardField();
  const [height, setHeight] = useState(0);
  const latest = useRef(change);
  useEffect(() => {
    latest.current = change;
  });
  useEffect(() => {
    let known = field.read();
    return field.subscribe(() => {
      if (field.read() === known) return;
      known = field.read();
      const next = field.content();
      latest.current(next, extractPlainTextFromComposerJSONContent(next));
    });
  }, [field]);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  const { remote } = computer;
  return (
    <View style={styles.stack}>
      {remote === null || !focused ? null : (
        <WordMenu
          field={field}
          mentions={{
            computer,
            remote,
            taskId,
            taskTitle: task?.title ?? "",
            chatId: chat.id,
            roots: (roots ?? []).map(({ root }) => root),
          }}
          commands={null}
          maxHeight={MENU_HEIGHT}
        />
      )}
      <View
        ref={control}
        style={[
          styles.field,
          {
            backgroundColor: colors.raised,
            borderColor: focused ? colors.link : "transparent",
          },
        ]}
      >
        <MessageInput
          ref={input}
          field={field}
          text={prompt}
          label={label}
          placeholder={placeholder}
          editable={!disabled}
          expanded
          scrolls={height > TALLEST}
          sideRoom={noRoom}
          onFocus={onFocus}
          onBlur={onBlur}
          onContentHeight={setHeight}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  field: {
    maxHeight: TALLEST,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: 1,
    overflow: "hidden",
  },
});

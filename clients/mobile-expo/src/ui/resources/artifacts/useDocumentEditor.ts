import type { JsonContent } from "@traycer/protocol/common/registry";
import { useState } from "react";
import { haptic, toast } from "../../parts";
import { copyText } from "../files/share";
import type { ArtifactBody, BodyChange } from "./body";
import {
  BLANK,
  draftOf,
  removePart,
  saveDraft,
  tickTask,
  type Draft,
  type Place,
} from "./document/edit";

export interface Editing {
  readonly place: Place;
  readonly draft: Draft;
}

export interface DocumentEditor {
  /** The one open field, or `null`. */
  readonly editing: Editing | null;
  /** A tap on a part changes it, in place of following its links. */
  readonly writing: boolean;
  readonly setWriting: (writing: boolean) => void;
  /** `false` for a part that is not text. */
  readonly edit: (node: JsonContent) => boolean;
  /** Starts a new part below this one, or in an empty document. */
  readonly add: (below: JsonContent | null) => void;
  readonly close: () => void;
  readonly finish: (editing: Editing, text: string) => void;
  readonly remove: (node: JsonContent) => void;
  readonly tick: (task: JsonContent, done: boolean) => void;
}

/** Changes a live document one part at a time. */
export function useDocumentEditor(
  write: ArtifactBody["write"] | null,
): DocumentEditor {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [writing, setWriting] = useState(false);

  async function save({ place, draft }: Editing, text: string): Promise<void> {
    if (text === draft.text) return;
    const failed = (): void =>
      toast({
        message: "Couldn’t save your change.",
        tone: "error",
        action: {
          label: "Copy text",
          onPress: () => void copyText(text, "Copied"),
        },
      });
    if (write === null) return failed();
    try {
      const saved = { apart: false };
      const sent = write((fragment) => {
        saved.apart = saveDraft(fragment, place, draft, text) === "both";
      });
      if (saved.apart)
        toast({
          message:
            "Someone else changed this part. Your version was added below it.",
        });
      await sent;
    } catch {
      failed();
    }
  }

  async function change(run: BodyChange): Promise<void> {
    try {
      if (write === null) throw new Error("The document is unavailable.");
      await write(run);
    } catch {
      toast({ message: "Couldn’t save your change.", tone: "error" });
    }
  }

  return {
    editing,
    writing,
    setWriting(next) {
      setWriting(next);
      if (!next) setEditing(null);
    },
    edit(node) {
      const draft = draftOf(node);
      if (draft !== null) setEditing({ place: { node, below: false }, draft });
      return draft !== null;
    },
    add: (below) =>
      setEditing({ place: { node: below, below: true }, draft: BLANK }),
    close: () => setEditing(null),
    finish(ending, text) {
      setEditing((current) => (current === ending ? null : current));
      void save(ending, text);
    },
    remove(node) {
      let restore: BodyChange | null = null;
      haptic("warning");
      void change((fragment) => {
        restore = removePart(fragment, node);
      });
      toast({
        message: "Removed",
        action: {
          label: "Undo",
          onPress: () => {
            if (restore !== null) void change(restore);
          },
        },
      });
    },
    tick(task, done) {
      haptic("selection");
      void change(() => tickTask(task, done));
    },
  };
}

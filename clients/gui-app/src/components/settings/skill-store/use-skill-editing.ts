import { useState } from "react";
import {
  useSkillEdit,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillIsFollowed,
  type SkillVersion,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import { FROZEN_EDIT, FROZEN_SAVE } from "./skill-dialog-words";

/** What the person has typed into a skill's files, and what can be done with it. */
export interface SkillEditing {
  /** The files that are open for editing, by their paths, as they stand. */
  readonly drafts: ReadonlyMap<string, string>;
  /** Something was typed that is not saved. */
  readonly unsaved: boolean;
  /** Why no file can be opened for editing; null where one can. */
  readonly locked: string | null;
  /** Why what was typed cannot be saved; null where it can. */
  readonly unsavable: string | null;
  /** The skill has another text than when the editing began, which saving replaces. */
  readonly overtaken: boolean;
  readonly saving: boolean;
  readonly onEdit: (path: string, text: string) => void;
  readonly onType: (path: string, text: string) => void;
  readonly onCancel: (path: string) => void;
  /** Saves all that was typed as one version, asked for beside the file at `path`. */
  readonly onSave: (path: string) => void;
  /** The file whose editing has just ended, which gives the keyboard back to its Edit; that says so with `onReturned`. */
  readonly returnsTo: string | null;
  readonly onReturned: () => void;
}

interface OpenFiles {
  /** The shared version when the first of them was opened. */
  readonly since: string;
  readonly opened: ReadonlyMap<string, string>;
  readonly drafts: ReadonlyMap<string, string>;
}

/**
 * An admin's editing of a skill's own text; null for anyone else, and for a
 * followed skill, whose text is its repository's. A change from elsewhere takes
 * nothing away that was typed: a skill that is frozen meanwhile only cannot be
 * saved.
 */
export function useSkillEditing(
  environmentId: string,
  skill: SkillWithCopy,
  /** The version in use here, once it is read. */
  version: SkillVersion | undefined,
): SkillEditing | null {
  const [files, setFiles] = useState<OpenFiles | null>(null);
  const [returnsTo, setReturnsTo] = useState<string | null>(null);
  const edit = useSkillEdit(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const { shared } = skill;
  if (!skill.reviewer || skillIsFollowed(skill) || shared === null) return null;
  const drafts = files?.drafts ?? NOTHING_OPEN;
  const typed = new Map(
    [...drafts].filter(([path, text]) => files?.opened.get(path) !== text),
  );
  const frozen = skill.mode === "frozen";
  const emptied = [...typed.values()].some((text) => text.trim() === "");
  return {
    drafts,
    unsaved: typed.size > 0,
    locked: frozen ? FROZEN_EDIT : null,
    unsavable: whyUnsavable(frozen, emptied),
    overtaken: files !== null && files.since !== shared,
    saving: edit.isPending,
    onEdit: (path, text) =>
      setFiles({
        since: files?.since ?? shared,
        opened: new Map(files?.opened).set(path, text),
        drafts: new Map(drafts).set(path, text),
      }),
    onType: (path, text) => {
      if (files !== null)
        setFiles({ ...files, drafts: new Map(drafts).set(path, text) });
    },
    onCancel: (path) => {
      if (files === null) return;
      setReturnsTo(path);
      const left = new Map(drafts);
      left.delete(path);
      setFiles(left.size === 0 ? null : { ...files, drafts: left });
    },
    onSave: (path) => {
      const end = () => {
        setFiles(null);
        setReturnsTo(path);
      };
      if (typed.size === 0) end();
      else if (version !== undefined && !writing)
        edit.mutate(
          { version, texts: typed, base: shared },
          {
            onSuccess: ({ kind }) => {
              if (kind === "written") end();
            },
          },
        );
    },
    returnsTo,
    onReturned: () => setReturnsTo(null),
  };
}

const NOTHING_OPEN: ReadonlyMap<string, string> = new Map();

function whyUnsavable(frozen: boolean, emptied: boolean): string | null {
  if (frozen) return FROZEN_SAVE;
  return emptied ? "A file can't be empty." : null;
}

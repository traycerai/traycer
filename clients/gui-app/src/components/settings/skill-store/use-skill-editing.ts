import { useState } from "react";
import {
  SKILL_ENTRY_FILE,
  parseSkillMarkdown,
} from "@/components/settings/panels/provider-skill-markdown";
import {
  useSkillEdit,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillIsFollowed,
  type ListedSkill,
  type SkillVersion,
  type SkillWithCopy,
} from "@/lib/skill-store/skill-store-answers";
import { DECIDE_FIRST } from "@/lib/skill-store/skill-store-words";
import {
  FROZEN_EDIT,
  FROZEN_SAVE,
  LOCK_TOOLTIP_MEMBER,
  SKILL_WAS_DELETED,
  editInRepository,
  fileWasDeleted,
  whyNameRefused,
} from "./skill-dialog-words";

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
  /** A write on the skill is on its way, from whichever control. */
  readonly writing: boolean;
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
  readonly files: ReadonlyMap<string, OpenFile>;
}

interface OpenFile {
  readonly opened: string;
  readonly text: string;
}

/**
 * An admin's editing of a skill's own text; null for anyone else, and for a
 * followed skill, whose text is its repository's. A change from elsewhere takes
 * nothing away that was typed: whatever becomes of the skill, its text stays
 * open, and only cannot be saved.
 */
export function useSkillEditing(input: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  /** The version in use here, once it is read. */
  readonly version: SkillVersion | undefined;
  /** Somebody deleted the skill while it was open. */
  readonly deleted: boolean;
  /** The skills listed with it, whose names it cannot take. */
  readonly listed: readonly ListedSkill[];
}): SkillEditing | null {
  const { environmentId, skill, version, deleted, listed } = input;
  const [open, setOpen] = useState<OpenFiles | null>(null);
  const [returnsTo, setReturnsTo] = useState<string | null>(null);
  const edit = useSkillEdit(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const { shared } = skill;
  if (open === null && (whyNotHere(skill) !== null || shared === null))
    return null;
  const files = open?.files ?? NOTHING_OPEN;
  const typed = new Map(
    [...files].flatMap(([path, { opened, text }]) =>
      text === opened ? [] : [[path, text]],
    ),
  );
  const change = (path: string, file: OpenFile | null) => {
    const next = new Map(files);
    if (file === null) next.delete(path);
    else next.set(path, file);
    const since = open?.since ?? shared;
    setOpen(next.size === 0 || since === null ? null : { since, files: next });
  };
  return {
    drafts: new Map([...files].map(([path, { text }]) => [path, text])),
    unsaved: typed.size > 0,
    locked: skill.mode === "frozen" ? FROZEN_EDIT : whyUndecided(skill),
    unsavable: deleted
      ? SKILL_WAS_DELETED
      : (whyNotHere(skill) ??
        whyUndecided(skill) ??
        whyUnsavable(skill, version, typed) ??
        whyRenameRefused(skill, typed, listed)),
    overtaken: open !== null && open.since !== shared,
    saving: edit.isPending,
    writing,
    onEdit: (path, text) => change(path, { opened: text, text }),
    onType: (path, text) => {
      const file = files.get(path);
      if (file !== undefined) change(path, { ...file, text });
    },
    onCancel: (path) => {
      setReturnsTo(path);
      change(path, null);
    },
    onSave: (path) => {
      const end = () => {
        setOpen(null);
        setReturnsTo(path);
      };
      if (typed.size === 0) end();
      else if (version !== undefined && shared !== null && !writing)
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

const NOTHING_OPEN: ReadonlyMap<string, OpenFile> = new Map();

/** Why the skill cannot have the name typed into its `SKILL.md`: the skill that has it would be used no more. */
function whyRenameRefused(
  skill: SkillWithCopy,
  typed: ReadonlyMap<string, string>,
  listed: readonly ListedSkill[],
): string | null {
  const { name } = parseSkillMarkdown(typed.get(SKILL_ENTRY_FILE) ?? "");
  return name === null || name === skill.inUse.name
    ? null
    : whyNameRefused(name, { skills: listed });
}

/** Why the skill's text is not this person's to edit here; null where it is. */
function whyNotHere(skill: SkillWithCopy): string | null {
  if (!skill.reviewer) return LOCK_TOOLTIP_MEMBER;
  return skill.source !== null && skillIsFollowed(skill)
    ? editInRepository(skill.source)
    : null;
}

/**
 * The text in use here can be a change that waits for an admin: an edit of it
 * would take the change in for everyone, with nobody having decided on it.
 */
function whyUndecided({ shared, inUse }: SkillWithCopy): string | null {
  return inUse.version === shared ? null : DECIDE_FIRST;
}

function whyUnsavable(
  skill: SkillWithCopy,
  version: SkillVersion | undefined,
  typed: ReadonlyMap<string, string>,
): string | null {
  if (skill.mode === "frozen") return FROZEN_SAVE;
  // The save takes the version's files, so it would leave this one out unsaid.
  const gone = [...typed.keys()].find(
    (path) => version?.files.every((file) => file.path !== path) ?? false,
  );
  if (gone !== undefined) return fileWasDeleted(gone, typed.size > 1);
  return [...typed.values()].some((text) => text.trim() === "")
    ? "A file can't be empty."
    : null;
}

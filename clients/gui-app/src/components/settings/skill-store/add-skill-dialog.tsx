import { useId, useRef, useState, type ReactNode } from "react";
import { Folder, Upload } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useShippedSkillsQuery } from "@/hooks/skill-store/use-shipped-skills-query";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useSkillAdd } from "@/hooks/skill-store/use-skill-store-writes";
import {
  appliesToPick,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import {
  isLeftOut,
  notASkill,
  readSkillDrop,
  type DroppedEntry,
  type DroppedSkill,
  type SkillDrop,
  type SkillFolderFile,
} from "@/lib/skill-store/skill-drop";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import type {
  SkillsPick,
  SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { AppliesToPopover } from "./applies-to-panel";
import { NAME_ALREADY_HERE, notASkillLine } from "./skill-dialog-words";

/**
 * Add skill: a skill folder, a .zip or a SKILL.md, dropped or chosen, added
 * to the pick's environment as an ordinary skill of it. Where it applies
 * starts from the pick. Once Add is pressed the dialog stays until the add
 * ends, and closes once the list shows the new skill.
 */
export function AddSkillDialog(props: {
  readonly pick: SkillsPick;
  readonly onClose: () => void;
}): ReactNode {
  const { environment } = props.pick;
  const [drop, setDrop] = useState<SkillDrop | null>(null);
  // What was given last: a slower read of something given before it is
  // dropped when it ends.
  const latestRead = useRef(0);
  const [appliesTo, setAppliesTo] = useState<AppliesTo>(() =>
    appliesToPick(props.pick),
  );
  const mark = useJustAddedSkillStore((state) => state.mark);
  const add = useSkillAdd(environment.environmentId);
  const names = useEnvironmentSkillNames(environment.environmentId);
  const show = (reading: Promise<SkillDrop>): void => {
    latestRead.current += 1;
    const read = latestRead.current;
    void reading.then((next) => {
      if (read === latestRead.current) setDrop(next);
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !add.isPending) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={!add.isPending}
        aria-describedby={undefined}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <div className="flex min-w-0 items-baseline gap-2">
            <DialogTitle>Add skill</DialogTitle>
            <span className="min-w-0 truncate text-muted-foreground">
              {environment.name}
            </span>
          </div>
        </DialogHeader>
        {drop?.kind === "skill" ? (
          <ReadSkillForm
            skill={drop}
            environment={environment}
            appliesTo={appliesTo}
            namesRead={names !== null}
            taken={!add.isPending && names !== null && names.has(drop.name)}
            pending={add.isPending}
            onAppliesTo={setAppliesTo}
            onReplace={() => {
              latestRead.current += 1;
              setDrop(null);
            }}
            onCancel={props.onClose}
            onAdd={() =>
              add.mutate(
                { skill: drop, appliesTo },
                {
                  // After the list is read again, so the new row's tint
                  // starts as the row shows.
                  onSettled: (result) => {
                    if (result?.kind !== "written") return;
                    if ("skillId" in result.answer) mark(result.answer.skillId);
                    props.onClose();
                  },
                },
              )
            }
          />
        ) : (
          <DropArea notASkill={drop?.label ?? null} onRead={show} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Every name the environment's skills go by, as the page lists them: each
 * listed skill's, and each built-in's the app on its computer ships. Null
 * until the environment's own list is read: the store does not refuse a name
 * already in use, so Add waits for it. A built-in's name needs no wait, as the
 * store keeps names starting `traycer-` for the built-ins.
 */
function useEnvironmentSkillNames(
  environmentId: string,
): ReadonlySet<string> | null {
  const list = useSkillListQuery(environmentId);
  const scope = useTeamViewingHost();
  const shipped = useShippedSkillsQuery(environmentId, scope.client);
  if (list.data === undefined || list.data === null) return null;
  return new Set([
    ...list.data.skills.map(skillName),
    ...(shipped.data?.outcome === "listed"
      ? shipped.data.skills.map((skill) => skill.name)
      : []),
  ]);
}

function DropArea(props: {
  /** What was last given, when it was not a skill. */
  readonly notASkill: string | null;
  readonly onRead: (reading: Promise<SkillDrop>) => void;
}): ReactNode {
  const chooser = useRef<HTMLInputElement>(null);
  const folderChooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div className="px-5 py-4">
      <div
        className={cn(
          "flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground transition-colors",
          dragging && "border-primary bg-primary/10",
          !dragging &&
            (props.notASkill === null ? "border-border" : "border-destructive"),
        )}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (
            !event.currentTarget.contains(
              event.relatedTarget instanceof Node ? event.relatedTarget : null,
            )
          )
            setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const given = droppedEntries(event.dataTransfer);
          if (given.length > 0) props.onRead(readGiven(given));
        }}
      >
        <Upload aria-hidden className="size-5" />
        <p>Drop a skill folder, a .zip or a SKILL.md</p>
        {props.notASkill === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {notASkillLine(props.notASkill)}
          </p>
        )}
        <input
          ref={chooser}
          type="file"
          accept=".zip,.md"
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.item(0) ?? null;
            event.target.value = "";
            if (file !== null)
              props.onRead(
                readGiven([{ name: file.name, entry: fileEntry(file) }]),
              );
          }}
        />
        <input
          ref={(input) => {
            folderChooser.current = input;
            // React has no prop for it; without it the picker chooses files.
            input?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const given = chosenInFolderPicker(event.target.files);
            event.target.value = "";
            if (given.length > 0) props.onRead(readGiven(given));
          }}
        />
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => chooser.current?.click()}
          >
            Choose file
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => folderChooser.current?.click()}
          >
            Choose folder
          </Button>
        </div>
      </div>
    </div>
  );
}

function ReadSkillForm(props: {
  readonly skill: DroppedSkill;
  readonly environment: SkillsPickEnvironment;
  readonly appliesTo: AppliesTo;
  /** The environment already has a skill of this name. */
  /** The environment's skill names are read, so whether the name is taken is known. */
  readonly namesRead: boolean;
  readonly taken: boolean;
  readonly pending: boolean;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onReplace: () => void;
  readonly onCancel: () => void;
  readonly onAdd: () => void;
}): ReactNode {
  const { skill } = props;
  const count = skill.files.length;
  const appliesToLabel = useId();
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/3 py-1 ps-2.5 pe-1">
          <Folder
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate font-mono text-ui-xs">
            {skill.label}
          </span>
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            · {count} {count === 1 ? "file" : "files"}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ms-auto"
            disabled={props.pending}
            onClick={props.onReplace}
          >
            Replace
          </Button>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3.5">
          <dt className="text-muted-foreground">Name</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            <span className="font-mono wrap-anywhere">{skill.name}</span>
            {props.taken ? (
              <span className="text-ui-xs text-destructive">
                {NAME_ALREADY_HERE}
              </span>
            ) : null}
          </dd>
          <dt className="text-muted-foreground">Description</dt>
          <dd className="min-w-0 whitespace-pre-line wrap-anywhere">
            {skill.description}
          </dd>
          <dt id={appliesToLabel} className="text-muted-foreground">
            Applies to
          </dt>
          <dd className="min-w-0">
            <AppliesToPopover
              environment={props.environment}
              appliesTo={props.appliesTo}
              appliesNow={null}
              othersKeepTraycers={false}
              place={{ labelledBy: appliesToLabel }}
              trigger={null}
              open={choosing}
              onOpenChange={setChoosing}
              disabled={props.pending}
              unavailable={null}
              pending={false}
              onApply={(appliesTo) => {
                setChoosing(false);
                props.onAppliesTo(appliesTo);
              }}
            />
          </dd>
        </dl>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="default-touch"
          disabled={props.pending}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="default-touch"
          disabled={!props.namesRead || props.taken || props.pending}
          onClick={props.onAdd}
        >
          {props.pending ? <MutedAgentSpinner /> : null}
          Add
        </Button>
      </DialogFooter>
    </>
  );
}

/** One thing given, by its name, with its files still being read. */
interface Given {
  readonly name: string;
  readonly entry: Promise<DroppedEntry>;
}

/**
 * What was dropped, taken while the drop event runs: the browser answers for
 * its items only then. A folder's files are read afterwards. Text or a link
 * dropped gives nothing.
 */
function droppedEntries(dataTransfer: DataTransfer): Given[] {
  return Array.from(dataTransfer.items).flatMap((item) => {
    if (item.kind !== "file") return [];
    const entry = item.webkitGetAsEntry();
    if (entry !== null && isFolder(entry))
      return [{ name: entry.name, entry: folderEntry(entry) }];
    const file = item.getAsFile();
    return file === null ? [] : [{ name: file.name, entry: fileEntry(file) }];
  });
}

/**
 * What the folder picker gave, as a drop gives it: the chosen folder, its
 * files by their path from it, leaving out what is never part of a skill. The
 * picker names each file from the chosen folder, which comes first. A picker
 * that cannot choose folders, as on some phones, gives files with no folder;
 * they are read as dropped files.
 */
function chosenInFolderPicker(files: FileList | null): Given[] {
  const chosen = Array.from(files ?? []).map((file) => ({
    file,
    segments: file.webkitRelativePath.split("/"),
  }));
  const name = chosen.at(0)?.segments[0] ?? "";
  if (name === "")
    return chosen.map(({ file }) => ({
      name: file.name,
      entry: fileEntry(file),
    }));
  const kept = chosen.filter(
    ({ segments }) => !segments.slice(1).some(isLeftOut),
  );
  return [
    {
      name,
      entry: Promise.all(
        kept.map(async ({ file, segments }): Promise<SkillFolderFile> => ({
          path: segments.slice(1).join("/"),
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      ).then((folderFiles): DroppedEntry => ({
        kind: "folder",
        name,
        files: folderFiles,
      })),
    },
  ];
}

/** What was given, read as a skill; a file that cannot be read makes it not one. */
function readGiven(given: readonly Given[]): Promise<SkillDrop> {
  return Promise.all(given.map((each) => each.entry)).then(readSkillDrop, () =>
    notASkill(given.map((each) => each.name)),
  );
}

async function fileEntry(file: File): Promise<DroppedEntry> {
  return {
    kind: "file",
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

async function folderEntry(
  folder: FileSystemDirectoryEntry,
): Promise<DroppedEntry> {
  return {
    kind: "folder",
    name: folder.name,
    files: await filesIn(folder, ""),
  };
}

/**
 * Every file in `folder`, by its path from the dropped folder. What is never
 * part of a skill is not walked at all, since a `.git` folder can be large.
 */
async function filesIn(
  folder: FileSystemDirectoryEntry,
  prefix: string,
): Promise<SkillFolderFile[]> {
  const entries = await entriesOf(folder.createReader());
  const nested = await Promise.all(
    entries
      .filter((entry) => !isLeftOut(entry.name))
      .map(async (entry): Promise<SkillFolderFile[]> => {
        const path = `${prefix}${entry.name}`;
        if (isFolder(entry)) return filesIn(entry, `${path}/`);
        if (!isFile(entry)) return [];
        const file = await new Promise<File>((resolve, reject) => {
          entry.file(resolve, reject);
        });
        return [{ path, bytes: new Uint8Array(await file.arrayBuffer()) }];
      }),
  );
  return nested.flat();
}

/** A folder hands over its entries a batch at a time, until a batch comes back empty. */
async function entriesOf(
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
  const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });
  return batch.length === 0 ? [] : [...batch, ...(await entriesOf(reader))];
}

function isFolder(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

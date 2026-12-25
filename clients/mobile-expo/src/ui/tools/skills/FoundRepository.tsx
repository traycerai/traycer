import { useMemo, useState } from "react";
import { FlatList, View } from "react-native";
import {
  skillSettingFields,
  type ScannedRepositorySkill,
  type SkillRepositoryEmpty,
  type SkillRepositoryFound,
  type SkillRepositorySource,
  type SkillSetting,
} from "@/lib/skill-store/skill-store-answers";
import {
  newSkillAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import type {
  SkillRepositoryFollowInput,
  SkillRepositoryImportInput,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  Card,
  Group,
  Heading,
  MainButton,
  Note,
  Page,
  Row,
  Toggle,
  useListProps,
} from "../../settings/controls";
import { NewAppliesTo } from "./NewAppliesTo";
import { OptionRow } from "./Options";
import {
  comes,
  importIsFull,
  MAX_IMPORT,
  settingOptions,
  shortSha,
  startsOn,
  tickedAtFirst,
  whyNoneComes,
  type AddSettings,
} from "./repository-choices";
import { useSkillEnvironment } from "./scope";

/** Why the last press added nothing, and whether it was to follow. */
export interface Refusal {
  readonly words: string;
  readonly follow: boolean;
}

interface Shared {
  readonly settings: AddSettings;
  /** The environment follows this branch and folder already. */
  readonly followedAlready: boolean;
  readonly busy: boolean;
  readonly refusal: Refusal | null;
  readonly onChange: () => void;
  readonly onFollow: (
    choice: Pick<
      SkillRepositoryFollowInput,
      "appliesTo" | "setting" | "newSkillsHere"
    >,
  ) => void;
}

const HOW = [
  {
    how: "follow",
    title: "Follow",
    description: "Git stays the home. Skills update from the repository.",
  },
  {
    how: "import",
    title: "Import",
    description: "Traycer keeps its own copy.",
  },
] as const;

function followedAlreadyWords({ label }: SkillRepositorySource): string {
  return `${label} is followed already. Its new skills come by themselves.`;
}

function toggled(
  ticked: ReadonlySet<string>,
  name: string,
): ReadonlySet<string> {
  const next = new Set(ticked);
  if (!next.delete(name)) next.add(name);
  return next;
}

/**
 * A repository with skills: whether to follow it or import from it, which of
 * its skills come, who gets them, and the setting they start on. Following
 * brings every skill, so only an import has some to pick.
 */
export function FoundRepository({
  found,
  bot,
  settings,
  followedAlready,
  importsMore,
  busy,
  refusal,
  onForgetRefusal,
  onChange,
  onFollow,
  onImport,
}: Shared & {
  found: SkillRepositoryFound;
  bot: BotPlace | null;
  /** Opened to import more of it, which leaves nothing to choose between. */
  importsMore: boolean;
  onForgetRefusal: () => void;
  onImport: (
    choice: Pick<
      SkillRepositoryImportInput,
      "appliesTo" | "mode" | "skillNames"
    >,
  ) => void;
}) {
  const { personal } = useSkillEnvironment();
  const listProps = useListProps();
  const { source, skills, mayPropose, unreadable } = found;
  const [pickedHow, setPickedHow] = useState<"follow" | "import">(
    mayPropose ? "follow" : "import",
  );
  const [pickedSetting, setPickedSetting] = useState<SkillSetting | null>(null);
  const [pickedPlaces, setPickedPlaces] = useState<AppliesTo | null>(null);
  const [ticked, setTicked] = useState(() => tickedAtFirst(skills));
  const [newSkillsHere, setNewSkillsHere] = useState(false);
  const { reviewer } = settings;
  const choosesHow = source.refKind === "branch" && !importsMore;
  const mayFollow = choosesHow && reviewer && !followedAlready;
  const follows = mayFollow && pickedHow === "follow";
  // Following also decides who gets what the repository adds later, so it
  // starts on the whole environment.
  const appliesTo = pickedPlaces ?? newSkillAppliesTo(follows ? null : bot);
  const setting = pickedSetting ?? startsOn(found, follows, settings);
  const coming = useMemo(() => skills.filter(comes).length, [skills]);
  const count = follows ? coming : ticked.size;
  const full = !follows && importIsFull(skills, ticked);
  // A Follow whose answer was lost turns to Import once the repository is
  // followed, and so does one whose person is no longer an admin.
  const said =
    refusal !== null && (refusal.follow === follows || !reviewer)
      ? refusal.words
      : null;
  const notes = [
    source.refKind === "pinned" &&
      `Taken at commit ${shortSha(source)}. It will not update.`,
    followedAlready && followedAlreadyWords(source),
    !followedAlready &&
      !found.truncated &&
      coming === 0 &&
      whyNoneComes(skills, follows),
    found.truncated &&
      "Showing the first 500 folders. Paste a folder link if a skill is missing.",
    full &&
      `Up to ${MAX_IMPORT} skills can be imported at once. Deselect one to choose another.`,
  ].filter((note) => note !== false);
  return (
    <FlatList
      {...listProps}
      data={skills}
      extraData={ticked}
      keyExtractor={(skill) => skill.name}
      ListHeaderComponent={
        <View style={{ gap: 20, paddingBottom: 8 }}>
          <Found source={source} busy={busy} onChange={onChange} />
          {notes.map((note) => (
            <Note key={note}>{note}</Note>
          ))}
          {choosesHow && (
            <Group
              footer={
                reviewer ? null : "Only an admin can follow a repository."
              }
            >
              {HOW.map(({ how, title, description }) => (
                <Row
                  key={how}
                  label={title}
                  detail={description}
                  chevron={false}
                  checked={how === (follows ? "follow" : "import")}
                  disabled={busy || (how === "follow" && !mayFollow)}
                  onPress={() => {
                    setPickedHow(how);
                    setPickedSetting(null);
                    onForgetRefusal();
                  }}
                />
              ))}
            </Group>
          )}
          <Group>
            <NewAppliesTo
              appliesTo={appliesTo}
              disabled={busy}
              onApply={setPickedPlaces}
            />
            <OptionRow
              label="Agents' changes"
              options={settingOptions(found, follows, personal)}
              value={setting}
              busy={false}
              disabled={busy || !reviewer}
              onChange={setPickedSetting}
            />
            {follows && mayPropose && (
              <NewSkillsHere
                isPublic={found.isPublic === true}
                value={newSkillsHere}
                disabled={busy}
                onChange={setNewSkillsHere}
              />
            )}
          </Group>
          {said !== null && <Note>{said}</Note>}
          <MainButton
            label={count === 1 ? "Add 1 skill" : `Add ${count} skills`}
            busy={busy}
            disabled={count === 0}
            onPress={() =>
              follows
                ? onFollow({
                    appliesTo,
                    setting,
                    newSkillsHere: mayPropose && newSkillsHere,
                  })
                : onImport({
                    appliesTo,
                    mode: skillSettingFields(setting).mode,
                    skillNames: [...ticked],
                  })
            }
          />
          <Heading>
            {follows
              ? `Skills found · ${coming}`
              : `Skills found · ${ticked.size} of ${coming}`}
          </Heading>
          {!follows && coming > 0 && (
            <Group>
              <Row
                label={ticked.size > 0 ? "Clear selection" : "Select all"}
                chevron={false}
                disabled={busy}
                onPress={() =>
                  setTicked(ticked.size > 0 ? new Set() : tickedAtFirst(skills))
                }
              />
            </Group>
          )}
        </View>
      }
      ListFooterComponent={
        unreadable.length === 0 ? undefined : (
          <View style={{ gap: 8, paddingTop: 12 }}>
            {unreadable.map(({ file, message }) => (
              <Note key={file}>{message}</Note>
            ))}
          </View>
        )
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === skills.length - 1}>
          <FoundSkill
            skill={item}
            checked={follows ? null : ticked.has(item.name)}
            disabled={busy || (full && !ticked.has(item.name))}
            onToggle={() => setTicked(toggled(ticked, item.name))}
          />
        </Card>
      )}
    />
  );
}

function FoundSkill({
  skill,
  checked,
  disabled,
  onToggle,
}: {
  skill: ScannedRepositorySkill;
  /** Null when every skill comes, so there is nothing to pick. */
  checked: boolean | null;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <Row
      label={skill.name}
      detail={skill.description}
      value={
        skill.alreadyHere
          ? "Already here"
          : skill.reserved
            ? "Reserved name"
            : undefined
      }
      chevron={false}
      checked={checked ?? undefined}
      disabled={!comes(skill) || (checked !== null && disabled)}
      onPress={checked === null ? undefined : onToggle}
    />
  );
}

function Found({
  source,
  busy,
  onChange,
}: {
  source: SkillRepositorySource;
  busy: boolean;
  onChange: () => void;
}) {
  return (
    <Group>
      <Row
        label={
          source.subpath === ""
            ? source.label
            : `${source.label}/${source.subpath}`
        }
        detail={source.refKind === "pinned" ? shortSha(source) : source.ref}
        symbol="arrow.triangle.branch"
      />
      <Row label="Change" chevron={false} disabled={busy} onPress={onChange} />
    </Group>
  );
}

function NewSkillsHere({
  isPublic,
  value,
  disabled,
  onChange,
}: {
  isPublic: boolean;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Toggle
      label="New skills become pull requests here"
      detail={isPublic ? "This repository is public." : undefined}
      value={value}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

/** A repository without skills yet, followed for the ones it gets later. */
export function EmptyRepository({
  found,
  settings,
  newSkillsGoElsewhere,
  followedAlready,
  busy,
  refusal,
  onChange,
  onFollow,
}: Shared & {
  found: SkillRepositoryEmpty;
  /** New skills go to a repository already, or nobody knows yet whether they do. */
  newSkillsGoElsewhere: boolean;
}) {
  const { source, mayPropose, isPublic, unreadable } = found;
  const [appliesTo, setAppliesTo] = useState<AppliesTo>({
    kind: "environment",
  });
  // On until the person says otherwise, since following brings nothing to see
  // without it, but never where it would move new skills or publish them.
  const [picked, setPicked] = useState<boolean | null>(null);
  const newSkillsHere = picked ?? (isPublic === false && !newSkillsGoElsewhere);
  return (
    <Page>
      <Found source={source} busy={busy} onChange={onChange} />
      <Note>
        {followedAlready
          ? followedAlreadyWords(source)
          : "No skills here yet. They come by themselves once the repository has some."}
      </Note>
      {unreadable.map(({ file, message }) => (
        <Note key={file}>{message}</Note>
      ))}
      {!followedAlready && (
        <Group>
          <NewAppliesTo
            appliesTo={appliesTo}
            disabled={busy}
            onApply={setAppliesTo}
          />
          {mayPropose && (
            <NewSkillsHere
              isPublic={isPublic === true}
              value={newSkillsHere}
              disabled={busy}
              onChange={setPicked}
            />
          )}
        </Group>
      )}
      {refusal !== null && <Note>{refusal.words}</Note>}
      <MainButton
        label="Follow"
        busy={busy}
        disabled={followedAlready}
        onPress={() => {
          // Followed, new skills go here, which would turn it off again.
          setPicked(newSkillsHere);
          onFollow({
            appliesTo,
            setting: startsOn(found, true, settings),
            newSkillsHere: mayPropose && newSkillsHere,
          });
        }}
      />
    </Page>
  );
}

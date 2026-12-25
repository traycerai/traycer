import { useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import {
  parseSkillMarkdown,
  SKILL_ENTRY_FILE,
} from "@/components/settings/panels/provider-skill-markdown";
import {
  ACCEPTING_RESTORES,
  acceptingStopsFollowingNotice,
  alreadyInUseLine,
  alreadyRemovedLine,
  APPLIES_TO,
  changeFrom,
  customizedMark,
  ONCE_ACCEPTED,
  READ_CHANGE_FAILED,
  READ_SKILL_FAILED,
  REVIEW_DIFF_HEADINGS,
  skillModeOptions,
  sourceMark,
  whyLine,
  type DiffHeadings,
} from "@/components/settings/skill-store/skill-dialog-words";
import { orderedWaitingChanges } from "@/components/settings/skill-store/skill-list-model";
import {
  reviewPositionOf,
  reviewSteps,
  type ReviewSteps,
} from "@/components/settings/skill-store/skill-open-selection";
import {
  movesOnly,
  useComparedChange,
  type VersionChange,
} from "@/components/settings/skill-store/skill-version-change";
import {
  useSkillFileTextQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillSettle,
  useSkillWriteOnItsWay,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  isNewSkill,
  modeOnceAccepted,
  skillIsCustomized,
  skillName,
  skillSourceOf,
  type ListedSkill,
  type NewSkillsMode,
  type SkillMode,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  possessive,
  sourceUpdateName,
  WAITING_FOR_AN_ADMIN,
} from "@/lib/skill-store/skill-store-words";
import { AppText, PrimaryButton } from "../../parts";
import { Group, Note, Page, Row, Segments } from "../../settings/controls";
import { useBarButtons } from "../../settings/frame";
import { Comparison } from "./Comparison";
import { SkillFiles } from "./Files";
import { WithFooter } from "./Footer";
import { useHeldWhile, useLeaveWhenGone } from "./leave";
import { useKeptFresh, useSkillLists, type SkillLists } from "./lists";
import { Age, Badge, reachOf } from "./marks";
import { OptionRow } from "./Options";
import { useSkillEnvironment } from "./scope";
import { ListsStatus, ReadFailed, Spinner } from "./status";
import { usePageTitle } from "./title";

type Waiting = [WaitingChange, ...WaitingChange[]];

interface Reviewed {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
}

function nonEmpty(
  changes: readonly WaitingChange[],
  fallback: WaitingChange,
): Waiting {
  const [first, ...rest] = changes;
  return first === undefined ? [fallback] : [first, ...rest];
}

/**
 * The skill after `decided` in Needs approval, once the decision's own write
 * has read the list again; null when that read did not answer.
 */
function nextReview({ skill, change }: Reviewed, { status, read }: SkillLists) {
  return status !== "ready" || read === null
    ? null
    : (reviewSteps(reviewPositionOf(skill, change.at), read.waiting)?.next ??
        null);
}

/**
 * One skill's waiting changes, for its reviewer to accept or decline. It steps
 * through the other skills that wait, and goes on to the next one after a
 * decision.
 */
export function Review({
  skillId,
  version,
}: {
  skillId: string;
  version: string;
}) {
  useKeptFresh();
  const lists = useSkillLists();
  const { read } = lists;
  const [at, setAt] = useState({ skillId, version });
  const [decided, setDecided] = useState<Reviewed | null>(null);
  const [done, setDone] = useState(false);
  const writing = useSkillWriteOnItsWay(at.skillId);
  const skill = read?.list.skills.find((each) => each.skillId === at.skillId);
  const change = skill?.waiting.find((each) => each.version === at.version);
  const shown = useHeldWhile(
    useMemo(
      (): Reviewed | undefined => skill && change && { skill, change },
      [skill, change],
    ),
    writing,
  );
  if (decided !== null) {
    setDecided(null);
    const next = nextReview(decided, lists);
    if (next === null) setDone(true);
    else setAt({ skillId: next.skillId, version: next.version });
  }
  const leave = useLeaveWhenGone(
    !done &&
      (lists.refused ||
        (lists.fresh.list && read !== null && shown === undefined)),
  );
  useEffect(() => {
    if (done) leave();
  }, [done, leave]);
  const steps =
    shown === undefined || read === null
      ? null
      : reviewSteps(
          reviewPositionOf(shown.skill, shown.change.at),
          read.waiting,
        );
  useSteps(steps, setAt);
  usePageTitle(shown === undefined ? null : skillName(shown.skill));
  if (shown === undefined || read === null)
    return (
      <Page refresh={lists.reread}>
        <ListsStatus lists={lists} found={false} />
      </Page>
    );
  const competing = shown.skill.waiting.length > 1;
  return (
    <OneSkill
      // Afresh once the shared version moves, or one change becomes several.
      key={[
        shown.skill.skillId,
        shown.skill.shared,
        competing ? "" : shown.change.version,
      ].join(":")}
      {...shown}
      steps={steps}
      newSkillsMode={read.list.newSkillsMode}
      reread={lists.reread}
      onDecided={() => setDecided(shown)}
      onStale={() => setDone(true)}
    />
  );
}

function useSteps(
  steps: ReviewSteps | null,
  go: (to: { readonly skillId: string; readonly version: string }) => void,
) {
  const step = (label: string, symbol: "chevron.up" | "chevron.down") => {
    const to =
      symbol === "chevron.up"
        ? (steps?.previous ?? null)
        : (steps?.next ?? null);
    return {
      label,
      symbol,
      disabled: to === null,
      menu: null,
      onPress: () => {
        if (to !== null) go({ skillId: to.skillId, version: to.version });
      },
    };
  };
  useBarButtons(
    "right",
    steps === null
      ? []
      : [
          step("Previous change", "chevron.up"),
          step("Next change", "chevron.down"),
        ],
  );
}

function OneSkill({
  skill,
  change: opened,
  steps,
  newSkillsMode,
  reread,
  onDecided,
  onStale,
}: Reviewed & {
  steps: ReviewSteps | null;
  newSkillsMode: NewSkillsMode;
  reread: () => Promise<unknown>;
  onDecided: () => void;
  onStale: () => void;
}) {
  const { environmentId } = useSkillEnvironment();
  const [version, setVersion] = useState(opened.version);
  // A decision settles the changes the reviewer saw, never one that came since.
  const [seen, setSeen] = useState(() => nonEmpty(skill.waiting, opened));
  const [mode, setMode] = useState<SkillMode>(() =>
    modeOnceAccepted(skill, newSkillsMode),
  );
  /** What is on screen: nobody settles a change they were not shown. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const settle = useSkillSettle(environmentId, { ...skill, waiting: seen });
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const changes = nonEmpty(orderedWaitingChanges(skill.waiting), opened);
  const competing = changes.length > 1;
  const change = changes.find((each) => each.version === version) ?? changes[0];
  const fresh = isNewSkill(skill);
  const source = sourceUpdateName(change);
  const replaced = !competing && skillIsCustomized(skill) ? source : null;
  const choose = (settlement: SkillSettlement) =>
    settle.mutate(settlement, {
      onSuccess: (result) => {
        if (result.kind === "written") onDecided();
        else onStale();
      },
    });
  const pending = settle.isPending ? settle.variables.choice : null;
  const off = writing || drawn !== change.version;
  const words = competing
    ? {
        decline: changes.length === 2 ? "Decline both" : "Decline all",
        accept: `Accept ${possessive(authorNameInLine(change.by))}`,
      }
    : replaced === null
      ? { decline: "Decline", accept: "Accept" }
      : { decline: "Keep yours", accept: "Take theirs" };
  return (
    <WithFooter
      footer={
        skill.reviewer ? (
          <>
            <PrimaryButton
              kind="secondary"
              label={words.decline}
              busy={pending === "decline"}
              disabled={off}
              style={styles.button}
              onPress={() => choose({ choice: "decline" })}
            />
            <PrimaryButton
              label={words.accept}
              busy={pending === "accept"}
              disabled={off}
              style={styles.button}
              onPress={() =>
                choose({
                  choice: "accept",
                  change,
                  mode: fresh ? mode : null,
                })
              }
            />
          </>
        ) : null
      }
    >
      <Page refresh={reread}>
        <Lead
          skill={skill}
          change={change}
          waiting={changes.length}
          steps={steps}
        />
        {!skill.reviewer && <Note>{WAITING_FOR_AN_ADMIN}</Note>}
        {competing && (
          <Group
            footer={
              changes.length === 2
                ? "Accepting one drops the other."
                : "Accepting one drops the others."
            }
          >
            {changes.map((each) => (
              <Row
                key={each.version}
                label={authorName(each.by)}
                chevron={false}
                checked={each.version === change.version}
                disabled={writing}
                onPress={() => {
                  setVersion(each.version);
                  setSeen(nonEmpty(skill.waiting, opened));
                }}
              >
                <Age at={each.at} />
              </Row>
            ))}
          </Group>
        )}
        {fresh ? (
          <NewSkill
            key={change.version}
            skill={skill}
            change={change}
            mode={mode}
            disabled={writing}
            onMode={setMode}
            onDrawn={setDrawn}
          />
        ) : (
          <Change
            key={change.version}
            skill={skill}
            change={change}
            competing={competing}
            replaced={replaced}
            onDrawn={setDrawn}
          />
        )}
      </Page>
    </WithFooter>
  );
}

function Lead({
  skill,
  change,
  waiting,
  steps,
}: Reviewed & { waiting: number; steps: ReviewSteps | null }) {
  const { source } = skill;
  const update = waiting > 1 ? null : sourceUpdateName(change);
  const reach =
    waiting > 1 || isNewSkill(skill)
      ? null
      : reachOf(
          change.gone ? (skill.inUse?.places ?? []) : change.places,
          skill.owner,
        );
  return (
    <View style={styles.lead}>
      <View style={styles.line}>
        <AppText kind="subhead" style={styles.shrink}>
          {waiting > 1
            ? `${waiting} changes waiting`
            : update !== null
              ? `Update from ${update}`
              : changeFrom(skill, change)}
        </AppText>
        {waiting === 1 && <Age at={change.at} />}
        <View style={styles.fill} />
        {steps !== null && (
          <AppText kind="footnote" tone="muted">
            {steps.position} of {steps.count}
          </AppText>
        )}
      </View>
      <View style={styles.marks}>
        {source !== null && (
          <Badge label={sourceMark(source).label} tone="muted" />
        )}
        {source !== null &&
          source.customized &&
          (waiting > 1 || update !== null) && (
            <Badge
              label={customizedMark(source, skill.mode).label}
              tone="notice"
            />
          )}
        {reach !== null && <Badge label={reach} tone="muted" />}
      </View>
    </View>
  );
}

function headingsOf(
  change: WaitingChange,
  competing: boolean,
  replaced: string | null,
  theirs: boolean,
): DiffHeadings {
  if (competing) return { before: "Yours", after: authorName(change.by) };
  const source = sourceUpdateName(change);
  if (source === null) return REVIEW_DIFF_HEADINGS;
  if (replaced === null) return { before: "Now", after: source };
  return theirs
    ? { before: "Before", after: "Now" }
    : { before: "Yours", after: source };
}

const SIDES = ["yours", "theirs"] as const;

/** A change against the version agents have now. */
function Change({
  skill,
  change,
  competing,
  replaced,
  onDrawn,
}: Reviewed & {
  competing: boolean;
  /** The repository whose update would replace edits made here. */
  replaced: string | null;
  onDrawn: (version: string | null) => void;
}) {
  const { environmentId } = useSkillEnvironment();
  const [side, setSide] = useState<(typeof SIDES)[number]>("yours");
  const settled = replaced === null ? null : (skill.source?.settled ?? null);
  const theirs = settled !== null && side === "theirs";
  const beforeVersion = theirs ? settled : skill.shared;
  const source = sourceUpdateName(change);
  const compared = useComparedChange({
    environmentId,
    skillId: skill.skillId,
    beforeVersion,
    afterVersion: change.version,
    keepPlaces: source !== null,
  });
  const reading = compared.kind !== "read";
  useEffect(() => {
    if (reading) onDrawn(null);
  }, [reading, onDrawn]);
  const read = compared.kind === "read" ? compared.change : null;
  return (
    <>
      {source === null && <Note>{change.reason}</Note>}
      {skill.reviewer && (
        <Consequences
          change={change}
          inUse={
            skill.mode === "self_evolving" &&
            source === null &&
            read !== null &&
            !movesOnly(read)
          }
          compared={read}
          stopsFollowing={
            skill.mode === "auto_update" &&
            source === null &&
            change.changes.text &&
            !change.gone
          }
          personal={skill.owner.kind === "user"}
        />
      )}
      {settled !== null && (
        <Segments
          label="Compare"
          options={SIDES}
          value={side}
          display={(each) =>
            each === "yours" ? "Against yours" : "Their changes"
          }
          onChange={(next) => {
            onDrawn(null);
            setSide(next);
          }}
        />
      )}
      <Comparison
        key={beforeVersion}
        skill={skill}
        compared={compared}
        headings={headingsOf(change, competing, replaced, theirs)}
        movedAs="sentence"
        readFailed={READ_CHANGE_FAILED}
        entryFile={false}
        onDrawn={() => onDrawn(change.version)}
      />
    </>
  );
}

/** What a choice does, before the reviewer makes it. */
function Consequences({
  change,
  inUse,
  compared,
  stopsFollowing,
  personal,
}: {
  change: WaitingChange;
  /** In use where it was made already, or removed there. */
  inUse: boolean;
  compared: VersionChange | null;
  stopsFollowing: boolean;
  personal: boolean;
}): ReactNode {
  return (
    <>
      {inUse && (
        <Note>
          {change.gone
            ? alreadyRemovedLine(change.environment)
            : alreadyInUseLine(change.environment)}
        </Note>
      )}
      {compared?.restores && <Note>{ACCEPTING_RESTORES}</Note>}
      {stopsFollowing && <Note>{acceptingStopsFollowingNotice(personal)}</Note>}
    </>
  );
}

/** A new skill is read, not compared. */
function NewSkill({
  skill,
  change,
  mode,
  disabled,
  onMode,
  onDrawn,
}: Reviewed & {
  mode: SkillMode;
  disabled: boolean;
  onMode: (mode: SkillMode) => void;
  onDrawn: (version: string | null) => void;
}) {
  const { environmentId } = useSkillEnvironment();
  const { skillId } = skill;
  const personal = skill.owner.kind === "user";
  const version = useSkillVersionQuery(environmentId, skillId, change.version);
  const entry = version.data?.files.find(
    (file) => file.path === SKILL_ENTRY_FILE,
  );
  const text = useSkillFileTextQuery(
    environmentId,
    skillId,
    entry === undefined
      ? null
      : { version: change.version, sha256: entry.sha256 },
  );
  const read = version.isSuccess && text.isSuccess;
  useEffect(() => {
    onDrawn(read ? change.version : null);
  }, [read, change.version, onDrawn]);
  if (version.isError)
    return (
      <ReadFailed
        message={READ_SKILL_FAILED}
        retry={() => void version.refetch()}
      />
    );
  if (version.data === undefined) return <Spinner label="Loading the skill" />;
  const description =
    typeof text.data === "string"
      ? parseSkillMarkdown(text.data).description
      : null;
  const reach = reachOf(version.data.places, skill.owner);
  return (
    <>
      {description !== null && (
        <AppText kind="body" style={styles.words}>
          {description}
        </AppText>
      )}
      <Note>{whyLine(change.reason)}</Note>
      {skill.reviewer && (
        <Consequences
          change={change}
          inUse={skill.mode === "self_evolving"}
          compared={null}
          stopsFollowing={false}
          personal={personal}
        />
      )}
      <Group>
        {reach !== null && <Row label={APPLIES_TO} value={reach} />}
        <OptionRow
          label={ONCE_ACCEPTED}
          options={skillModeOptions(skillSourceOf(skill), personal)}
          value={mode}
          busy={false}
          disabled={disabled || !skill.reviewer}
          onChange={onMode}
        />
      </Group>
      <SkillFiles
        source={{ kind: "store", skillId, version: change.version }}
        files={version.data.files}
      />
    </>
  );
}

const styles = StyleSheet.create({
  button: { flex: 1 },
  lead: { gap: 8, paddingHorizontal: 16 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  marks: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  words: { paddingHorizontal: 16 },
});

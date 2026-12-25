import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useStore } from "zustand";
import {
  CHAT_FORK_SECOND_CHAT_NOTICE,
  chatForkLatestDescription,
  chatForkTargetVerdict,
  CROSS_HOST_SHALLOW_FORK_NOTICE,
  verdictAllowsSubmit,
  verdictNotice,
  type ChatForkTargetVerdict,
} from "@/components/chat/chat-fork-target";
import {
  hostOptionTeamOwner,
  pickableHostOptions,
} from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  forkModeTitlePrefix,
  type ChatForkBoundary,
} from "@/lib/chats/chat-fork-source";
import { chatNoun, displayTitle } from "@/lib/display-title";
import { clearChatForkWorkspacesForEpic } from "@/lib/worktree/chat-fork-workspace-staging";
import type { Chat, ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { type as text, useAppearance } from "../../appearance";
import { RunControls } from "../../chat/pickers/RunControls";
import { useRun, type Run } from "../../chat/pickers/run";
import { AppText, haptic, PrimaryButton } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, Row, SkeletonRows } from "../../shell/rows";
import { useScreenActive } from "../../shell/stack";
import { toast } from "../../shell/toast";
import {
  createSandbox,
  NewSandbox,
  SandboxStartError,
  wakeSandbox,
  type SandboxChoice,
  type StartProgress,
} from "../../tools/sandbox";
import { refreshTask, useHostList, useTaskLive } from "../live";
import { failureText, forkChat, onOwner, Refusal } from "../writes";
import { attachToTeam } from "./attach";
import type { Source } from "./ChangeComputer";
import { ownerUserIdOf, reach, usable } from "./destinations";
import {
  ForkFolders,
  readForkFolders,
  rememberForkFolders,
} from "./ForkFolders";
import {
  NO_FOLDERS,
  readForkStart,
  threadBotOf,
  usePublication,
  type ForkStart,
} from "./fork-source";
import { HostList, transferChoice } from "./HostList";

/**
 * Copies a chat into a new one, on its own computer or another. Null `boundary`
 * copies up to the latest saved point; a reply's boundary copies up to it. With
 * `onlyHostIds` it runs on one of those computers, and not in a new sandbox.
 */
export function ForkChat({
  source,
  boundary,
  initialHostId,
  onlyHostIds,
}: {
  source: Source;
  boundary: ChatForkBoundary | null;
  initialHostId: string;
  onlyHostIds: ReadonlySet<string> | null;
}) {
  const { computer, task, chat, hostId, kind } = source;
  const go = useNavigator();
  const { colors } = useAppearance();
  const { live } = useTaskLive(computer, task.id);
  const list = useHostList(computer);
  const untitled = chat.title.trim() === "";
  const [title, setTitle] = useState(
    untitled ? "" : `${forkModeTitlePrefix("plain")} - ${chat.title.trim()}`,
  );
  const [start, setStart] = useState<ForkStart | "loading" | "failed">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const [targetId, setTargetId] = useState(initialHostId);
  const [target, setTarget] = useState<{
    readonly hostId: string;
    readonly client: ComputerClient | null;
    readonly note: string | null;
    readonly failed: boolean;
  } | null>(null);
  const [fresh, setFresh] = useState<NewHome | null>(null);
  const [busy, setBusy] = useState(false);
  const [doing, setDoing] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  useEffect(() => () => clearChatForkWorkspacesForEpic(task.id), [task.id]);

  const place = useMemo(
    () => ({ taskId: task.id, chatId: chat.id, hostId }),
    [task.id, chat.id, hostId],
  );
  useEffect(() => {
    const here = new AbortController();
    const { signal } = here;
    void readForkStart(computer, place, signal).then(
      (next) => signal.aborted || setStart(next),
      () => signal.aborted || setStart("failed"),
    );
    return () => here.abort();
  }, [computer, place, attempt]);

  const elsewhere = fresh === null && targetId !== hostId;
  const crossHost = fresh !== null || elsewhere;
  const host = list.hosts.find((row) => row.hostId === targetId) ?? null;
  const latestHost = useRef(host);
  useEffect(() => {
    latestHost.current = host;
  });
  const listed = host !== null;
  useEffect(() => {
    const picked = latestHost.current;
    if (!elsewhere || !listed || picked === null) return;
    const here = new AbortController();
    const put = (
      client: ComputerClient | null,
      note: string | null,
      ended: boolean,
    ) => {
      if (!here.signal.aborted)
        setTarget({ hostId: picked.hostId, client, note, failed: ended });
    };
    put(null, "Connecting…", false);
    void reach(computer, picked, here.signal, (label) =>
      put(null, label, false),
    ).then(
      (client) => put(client, null, false),
      (error: unknown) =>
        put(
          null,
          failureText(error, `Couldn’t connect to ${picked.name}.`),
          true,
        ),
    );
    return () => here.abort();
  }, [computer, elsewhere, listed, targetId, attempt]);

  const read = typeof start === "string" ? null : start;
  const seed = crossHost || read === null ? NO_FOLDERS : read.seed;
  const reached = elsewhere && target?.hostId === targetId ? target : null;
  // A new sandbox is made by Fork, so its model is picked on the chat's
  // computer and its Traycer is checked once it is on.
  const client = elsewhere ? (reached?.client ?? null) : (read?.owner ?? null);
  const publication = usePublication(
    crossHost ? (read?.owner ?? null) : null,
    task.id,
    chat.id,
    boundary?.assistantMessageId ?? null,
  );
  const verdict = chatForkTargetVerdict({
    isCrossHost: crossHost,
    version: fresh === null ? createVersionOf(client) : null,
    publication,
    chatKind: kind,
  });
  const bot =
    client === null || fresh !== null
      ? null
      : threadBotOf(live.rows, chat.id, hostId, client);

  const sourceHost = list.hosts.find((row) => row.hostId === hostId) ?? null;
  const team = teamOf(sourceHost);
  const attaches = teamToAttach(
    team?.teamId ?? null,
    fresh === null ? host : fresh.choice,
  );

  /** Makes the chosen sandbox, or goes back to the one a first try made. */
  async function settle({ choice, requestId, hostId: made }: NewHome) {
    const options = {
      // Leaving the screen does not end it: the sandbox is already paid for.
      signal: new AbortController().signal,
      onProgress: ({ label }: StartProgress) => setDoing(label),
    };
    try {
      return await (made === null
        ? createSandbox(computer, choice, requestId, {
            ...options,
            taskId: task.id,
            onCreated: (createdId) => {
              setFresh({ choice, requestId, hostId: createdId });
              void hostDirectory(computer).refresh();
            },
          })
        : wakeSandbox(computer, made, options));
    } catch (error) {
      if (error instanceof SandboxStartError && error.needsFreshRequest)
        setFresh(newHome(choice));
      throw error;
    }
  }

  async function fork(run: Run) {
    const settings = run.read();
    if (client === null || read === null || settings === null) return;
    // Taken now: leaving the screen forgets them.
    const work = readForkFolders(
      task.id,
      fresh === null ? (client.remote?.hostId ?? null) : null,
      seed,
    );
    setBusy(true);
    setFailed(null);
    try {
      if (attaches !== null) {
        const here = list.hosts.find(
          (row) => row.hostId === computer.remote?.hostId,
        );
        await attachToTeam(
          computer,
          team === null ? read.owner : teamOf(here ?? null) ? null : computer,
          task.id,
          attaches.teamId,
        );
      }
      const destination = fresh === null ? client : await settle(fresh);
      if (fresh !== null) {
        const now = chatForkTargetVerdict({
          isCrossHost: true,
          version: createVersionOf(destination),
          publication,
          chatKind: kind,
        });
        if (!verdictAllowsSubmit(now))
          throw new Refusal(noticeOf(now) ?? "Couldn’t fork it. Try again.");
        setDoing("Forking…");
      }
      const chatId = await onOwner(
        computer,
        destination.remote?.hostId ?? null,
        (owner) =>
          forkChat(owner, {
            taskId: task.id,
            chatId: globalThis.crypto.randomUUID(),
            title: title.trim(),
            boundary: boundary ?? {
              sourceChatId: chat.id,
              assistantMessageId: null,
              interviewBlockId: null,
              carriedInterviews: "settled",
            },
            sourceOwnerUserId: ownerUserIdOf(live, chat.id),
            threadOf: bot?.id ?? null,
            parentId: null,
            settings,
            ...work,
            crossHost,
          }),
      );
      haptic("success");
      if (!crossHost && work.folders !== null)
        rememberForkFolders(task.id, hostId, work.folders);
      refreshTask(computer, task.id);
      const now = Date.now();
      const made: Chat = {
        id: chatId,
        title:
          title.trim() || displayTitle("", bot === null ? "bot" : "thread"),
        kind: bot === null ? "bot" : "thread",
        parentId: bot?.id ?? null,
        ...(bot === null ? {} : { threadOf: bot.id }),
        createdAt: now,
        updatedAt: now,
        ...(destination.remote === null ||
        destination.remote.hostId === computer.remote?.hostId
          ? {}
          : { remoteHostId: destination.remote.hostId }),
      };
      const open = () => go.openChat(task, made, null);
      if (shown.current) open();
      else
        toast({
          message: `Forked to ${made.title}.`,
          action: { label: "Open", onPress: open },
        });
    } catch (error) {
      const message = failureText(error, "Couldn’t fork it. Try again.");
      if (!shown.current) {
        toast({ tone: "error", message });
        return;
      }
      haptic("error");
      setFailed(message);
      setBusy(false);
      setDoing(null);
    }
  }

  function pickHost(picked: HostScopeOption) {
    haptic("selection");
    setFailed(null);
    setFresh(null);
    setTargetId(picked.hostId);
    go.back();
  }

  const notice = noticeOf(verdict);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    >
      {boundary?.assistantMessageId == null && (
        <AppText kind="subhead" tone="muted" style={styles.words}>
          {chatForkLatestDescription({ crossHost, chatKind: kind })}
        </AppText>
      )}
      <Group title="Title">
        <TextInput
          accessibilityLabel={`Fork ${chatNoun(kind)} title`}
          clearButtonMode="while-editing"
          editable={!busy}
          placeholder={displayTitle("", bot === null ? "bot" : "thread")}
          placeholderTextColor={colors.muted}
          returnKeyType="done"
          value={title}
          onChangeText={setTitle}
          style={[text.body, styles.field, { color: colors.text }]}
        />
      </Group>
      <Group
        title="Runs on"
        footer={
          bot !== null
            ? `The fork is a new thread of ${displayTitle(bot.title, "bot")}.`
            : crossHost
              ? `${CHAT_FORK_SECOND_CHAT_NOTICE} ${fresh === null ? "Files" : "It starts with no folder: files"} stay on ${sourceHost?.name ?? "the current computer"}. ${CROSS_HOST_SHALLOW_FORK_NOTICE}${attaches === null ? "" : ` It also lets computers in ${attaches.teamName} open this task.`}`
              : "Creates a second bot. This one stays as it is."
        }
      >
        <Row
          title="Computer"
          symbol="desktopcomputer"
          value={fresh === null ? (host?.name ?? computer.name) : "New sandbox"}
          trailing="chevron"
          disabled={busy || computer.remote === null}
          onPress={() =>
            go.push({
              title: "Computer",
              render: () => (
                <ForkTargets
                  computer={computer}
                  sourceHostId={hostId}
                  onlyHostIds={onlyHostIds}
                  selected={targetId}
                  chosen={fresh?.choice ?? null}
                  onChoose={(choice) => {
                    setFailed(null);
                    setFresh(newHome(choice));
                  }}
                  onPick={pickHost}
                />
              ),
            })
          }
        />
      </Group>
      {start === "failed" || reached?.failed ? (
        <Group>
          <Row
            title={
              start === "failed"
                ? "Couldn’t load this chat’s settings. Try again"
                : `${reached?.note ?? ""} Try again`
            }
            symbol="arrow.clockwise"
            onPress={() => {
              if (start === "failed") setStart("loading");
              setAttempt((count) => count + 1);
            }}
          />
        </Group>
      ) : client === null || read === null ? (
        <Group footer={reached?.note ?? undefined}>
          <SkeletonRows count={1} />
        </Group>
      ) : (
        <Fragment key={client.remote?.hostId}>
          {fresh === null && client.remote !== null && (
            <ForkFolders
              taskId={task.id}
              remote={client.remote}
              computerName={host?.name ?? client.name}
              seed={seed}
              disabled={busy}
            />
          )}
          <ForkRun
            client={client}
            source={source}
            settings={read.settings}
            busy={busy}
            allowed={
              verdictAllowsSubmit(verdict) &&
              (untitled || title.trim() !== "") &&
              client.remote !== null
            }
            submit={fork}
          >
            {[notice, failed, doing].map(
              (line, index) =>
                line !== null && (
                  <AppText
                    key={index}
                    kind="subhead"
                    tone={index === 1 ? "error" : "muted"}
                    accessibilityLiveRegion="polite"
                    style={styles.words}
                  >
                    {line}
                  </AppText>
                ),
            )}
          </ForkRun>
        </Fragment>
      )}
    </ScrollView>
  );
}

interface Team {
  readonly teamId: string;
  readonly teamName: string;
}

function teamOf(host: HostScopeOption | null): Team | null {
  return host === null ? null : hostOptionTeamOwner(host);
}

/** The team whose computers must first be let into the task, or null. */
function teamToAttach(
  sourceTeamId: string | null,
  to: HostScopeOption | SandboxChoice | null,
): Team | null {
  const team =
    to === null
      ? null
      : "configuration" in to
        ? to.configuration.kind === "team"
          ? to.configuration
          : null
        : hostOptionTeamOwner(to);
  return team?.teamId === sourceTeamId ? null : team;
}

/** A sandbox Fork makes, in place of a computer that exists. */
interface NewHome {
  readonly choice: SandboxChoice;
  /** Kept for every retry, so a lost answer never makes a second sandbox. */
  readonly requestId: string;
  /** Null until it was made. */
  readonly hostId: string | null;
}

function newHome(choice: SandboxChoice): NewHome {
  return { choice, requestId: globalThis.crypto.randomUUID(), hostId: null };
}

function createVersionOf(client: ComputerClient | null) {
  return client?.remote
    ? (client.remote.unaryVersion("epic.createChat") ?? false)
    : null;
}

function noticeOf(verdict: ChatForkTargetVerdict): string | null {
  return verdict.kind === "hostRefused"
    ? verdict.detail
    : verdictNotice(verdict);
}

function ForkTargets({
  computer,
  sourceHostId,
  onlyHostIds,
  selected,
  chosen,
  onChoose,
  onPick,
}: {
  computer: ComputerClient;
  sourceHostId: string;
  onlyHostIds: ReadonlySet<string> | null;
  selected: string;
  /** The new sandbox chosen before, or null. */
  chosen: SandboxChoice | null;
  onChoose: (choice: SandboxChoice) => void;
  onPick: (host: HostScopeOption) => void;
}) {
  const go = useNavigator();
  const active = useScreenActive();
  // The form steps back to this list, which is then done as well.
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (done && active) go.back();
  }, [done, active, go]);
  const list = useHostList(computer);
  const hosts = pickableHostOptions(list.hosts, sourceHostId).filter(
    (row) =>
      onlyHostIds?.has(row.hostId) !== false &&
      (row.hostId === sourceHostId || usable(row)),
  );
  return (
    <HostList
      hosts={hosts}
      choiceOf={transferChoice}
      selected={chosen === null ? selected : null}
      heading="Choose where the fork runs."
      first={
        computer.accountReads !== undefined &&
        onlyHostIds === null && (
          <Group>
            <Row
              title="New sandbox"
              subtitle="A computer in the cloud, billed by the hour while awake"
              symbol="plus"
              trailing={chosen === null ? "chevron" : "check"}
              onPress={() =>
                go.push({
                  title: "New sandbox",
                  render: () => (
                    <NewSandbox
                      computer={computer}
                      chosen={chosen}
                      onChoose={(choice) => {
                        onChoose(choice);
                        setDone(true);
                      }}
                    />
                  ),
                })
              }
            />
          </Group>
        )
      }
      aside={null}
      note={null}
      loading={list.status === "loading"}
      failed={list.status === "failed"}
      retry={() => {
        if (computer.remote !== null) void hostDirectory(computer).refresh();
      }}
      empty="No available computers."
      onPick={onPick}
    />
  );
}

/** The fork's model and permissions, checked against the computer it runs on. */
function ForkRun({
  client,
  source,
  settings,
  busy,
  allowed,
  submit,
  children,
}: {
  client: ComputerClient;
  source: Source;
  settings: ForkStart["settings"];
  busy: boolean;
  allowed: boolean;
  submit: (run: Run) => Promise<void>;
  children: ReactNode;
}) {
  const active = useScreenActive();
  const [picked, setPicked] = useState(settings);
  const run = useRun({
    computer: client,
    target: {
      kind: "new",
      epicId: source.task.id,
      draftKey: `fork:${source.chat.id}`,
    },
    settings: picked,
    settingsPending: false,
    accountChosen: true,
    active,
    onSettings: (change) => setPicked(change.settings),
  });
  const ready = useStore(
    run.store,
    (state) =>
      state.selection.modelSlug !== "" &&
      (state.selectionCatalogConfirmed || state.selectionHealedForDisplay),
  );
  return (
    <>
      <Group title="Runs with">
        <View style={styles.run}>
          <AppText kind="body" style={styles.label}>
            Model and permissions
          </AppText>
          <RunControls
            run={run}
            disabled={busy}
            turnActive={false}
            onSheet={() => undefined}
          />
        </View>
      </Group>
      {children}
      <View style={styles.button}>
        <PrimaryButton
          label="Fork"
          busy={busy}
          disabled={!allowed || !ready}
          onPress={() => void submit(run)}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40 },
  words: { paddingHorizontal: 32, paddingVertical: 8 },
  field: { minHeight: 50, paddingHorizontal: 16, paddingVertical: 12 },
  run: { minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, gap: 4 },
  label: { flexShrink: 1 },
  button: { paddingHorizontal: 16, paddingTop: 12 },
});

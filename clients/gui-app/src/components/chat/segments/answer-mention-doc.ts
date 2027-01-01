import type { JsonContent } from "@traycer/protocol/common/registry";
import { DEFAULT_GITHUB_MENTION_HOST } from "@traycer/protocol/common/github-mention-host";
import { drawnComposerText } from "@/components/chat/composer/content-renderer/drawn-composer-text";
import { cachedLookupTitle } from "@/components/chat/task-reference-resolution";
import { mentionNamesFromOpenTasks } from "@/hooks/composer/use-mention-names-in-text";
import { resolveTabTitle } from "@/lib/browser-view/browser-tab-display";
import { browserSessionOfTabAcrossCoordinators } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { readEpicTitlesFromCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";
import { splitPromptIntoComposerSegments } from "@/lib/composer/segments";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import { queryClient } from "@/lib/query-client";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

export const NO_TASK_TITLES: ReadonlyMap<string, string> = new Map();

/**
 * A sent answer as a doc with its mentions as chips, or `null` for one that
 * mentions nothing. The host records an answer as text, where a mention is only
 * its reference (`@epic:<id>`), so each is named from what this window holds,
 * then from `taskTitles`, and by its kind's word (`task`) where neither does.
 */
export function answerMentionDoc(
  text: string,
  taskTitles: ReadonlyMap<string, string>,
): JsonContent | null {
  if (!text.includes("@")) return null;
  const lines = text
    .split(/\r\n?|\n/)
    .map((line) => (line.length === 0 ? [] : lineNodes(line, taskTitles)));
  if (!lines.flat().some((node) => node.type === "mention")) return null;
  return {
    type: "doc",
    content: lines.map((content) =>
      content.length === 0
        ? { type: "paragraph" }
        : { type: "paragraph", content },
    ),
  };
}

/** A sent answer in the words its card and bubble draw, for find. */
export function drawnAnswerText(text: string): string {
  const doc = answerMentionDoc(text, NO_TASK_TITLES);
  return doc === null ? text : drawnComposerText(doc, Number.POSITIVE_INFINITY);
}

/** The tasks `doc` mentions that this window holds no title for. */
export function unnamedTaskIds(doc: JsonContent): ReadonlyArray<string> {
  const { epicId } = doc.attrs ?? {};
  if (doc.attrs?.contextType === "epic" && typeof epicId === "string") {
    return windowTaskTitle(epicId) === null ? [epicId] : [];
  }
  return (doc.content ?? []).flatMap(unnamedTaskIds);
}

/** A possessive and a sentence's punctuation after a reference, no part of it. */
const CLOSING_TEXT = /(?:['’]s)?[.,;:!?)\]}'"’”]*$/u;

/** A record's reference, which ends with its id's characters. */
const RECORD_REFERENCE =
  /^(?:(?:epic|bot|browser-tab):|(?:chat|terminal-agent|terminal|spec|ticket|story|review|html|canvas|file-artifact):[\w.-]+\/)[\w.-]+/u;

/** The reference `word` starts with, without the text written right after it. */
function referenceIn(word: string): string {
  const record = RECORD_REFERENCE.exec(word)?.[0] ?? word;
  return record.replace(CLOSING_TEXT, "");
}

function lineNodes(
  line: string,
  taskTitles: ReadonlyMap<string, string>,
): JsonContent[] {
  // The split takes a path that ends the text for one still being typed; the
  // line break says it is not.
  const segments = splitPromptIntoComposerSegments(`${line}\n`);
  return segments.flatMap((segment, index): JsonContent[] => {
    if (segment.type === "text") {
      const text =
        index === segments.length - 1
          ? segment.text.slice(0, -1)
          : segment.text;
      return textNodes(text);
    }
    const path = referenceIn(segment.path);
    const mention = mentionOf(path, taskTitles);
    if (mention === null) return textNodes(`@${segment.path}`);
    return [
      { type: "mention", attrs: mentionAttrsFromAttachment(mention) },
      ...textNodes(segment.path.slice(path.length)),
    ];
  });
}

function textNodes(text: string): JsonContent[] {
  return text.length === 0 ? [] : [{ type: "text", text }];
}

/** The mention `path` is the reference of, or `null` for any other `@` word. */
function mentionOf(
  path: string,
  taskTitles: ReadonlyMap<string, string>,
): MentionAttachment | null {
  const known = gitMention(path) ?? githubMention(path);
  if (known !== null) return known;
  const mention = createLegacyMentionAttachment(path);
  switch (mention.contextType) {
    case "file":
    case "folder":
      return isFilePath(path) ? mention : null;
    case "dashboard-request":
      // Its chip needs the task it is for, which the reference leaves out.
      return null;
    case "browser-tab":
      return browserTabMention(mention, path.slice("browser-tab:".length));
    case "epic":
      return {
        ...mention,
        label:
          windowTaskTitle(mention.epicId) ??
          taskTitles.get(mention.epicId) ??
          nameOf(path),
      };
    default:
      return { ...mention, label: nameOf(path) };
  }
}

/** The name a line of text gives the reference `path`, without its `@`. */
function nameOf(path: string): string {
  return mentionNamesFromOpenTasks(`@${path}`, "kept").slice(1);
}

/**
 * A file's or folder's path, and not a package's name (`@scope/pkg`) or an
 * import alias (`@/lib/utils`), which look like one with no extension.
 */
function isFilePath(path: string): boolean {
  return (
    /^(?:\/(?:home|Users|Volumes|root|tmp|private|var|opt|mnt|srv)\/|[A-Za-z]:[\\/])./u.test(
      path,
    ) || /\/(?:[^/]*\.[^/]+)?$/u.test(path)
  );
}

function browserTabMention(
  mention: Extract<MentionAttachment, { contextType: "browser-tab" }>,
  tabId: string,
): MentionAttachment {
  const session = browserSessionOfTabAcrossCoordinators(tabId);
  const tab = session?.tabs.find((candidate) => candidate.tabId === tabId);
  if (session === null || tab === undefined) {
    return { ...mention, tabId, label: nameOf(mention.path) };
  }
  return {
    ...mention,
    tabId,
    sessionId: session.sessionId,
    label: resolveTabTitle(tab),
    url: tab.url,
  };
}

const GIT_REFERENCE = /^git:(?:working-tree|commit:([0-9a-f]+)|branch:(.+))$/iu;

function gitMention(path: string): MentionAttachment | null {
  const match = GIT_REFERENCE.exec(path);
  if (match === null) return null;
  const commitHash = match.at(1) ?? null;
  const branchName = match.at(2) ?? null;
  const base = {
    kind: "mention",
    contextType: "git",
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: nameOf(path),
    description: "",
    branchName,
    commitHash,
  } as const;
  if (commitHash !== null) return { ...base, gitType: "against_commit" };
  return branchName !== null
    ? { ...base, gitType: "against_branch" }
    : { ...base, gitType: "against_uncommitted_changes" };
}

const GITHUB_REFERENCE =
  /^github-(pr|issue):(?:([^/\s]+)\/)?([^/\s]+)\/([^/\s#]+)#(\d+)$/u;

function githubMention(path: string): MentionAttachment | null {
  const match = GITHUB_REFERENCE.exec(path);
  if (match === null) return null;
  const [, kind, host, owner, repo, number] = match;
  const githubHost =
    match.at(2) === undefined ? DEFAULT_GITHUB_MENTION_HOST : host;
  const page = kind === "pr" ? "pull" : "issues";
  return {
    kind: "mention",
    contextType: kind === "pr" ? "github_pull_request" : "github_issue",
    path,
    pathKind: null,
    relPath: null,
    absolutePath: null,
    workspacePath: null,
    label: nameOf(path),
    description: `${owner}/${repo}#${number}`,
    githubHost,
    organizationLogin: owner,
    repositoryName: repo,
    issueNumber: Number(number),
    url: `https://${githubHost}/${owner}/${repo}/${page}/${number}`,
  };
}

/**
 * A task's title as this window holds it: open here, listed, or looked up. A
 * task still opening has no title yet, so the next source answers for it.
 */
function windowTaskTitle(taskId: string): string | null {
  const open = getOpenEpicRegistry().peek(taskId)?.store.getState().epic.title;
  if (open !== undefined && open.length > 0) return open;
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  if (userId === null) return null;
  const scope = { hostId: null, userId };
  const listed = readEpicTitlesFromCloudTaskCaches(queryClient, scope, [
    taskId,
  ]);
  return Object.hasOwn(listed, taskId)
    ? listed[taskId]
    : cachedLookupTitle(queryClient, scope, taskId);
}

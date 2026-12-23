/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Allowed).
 * Update that file whenever this settings surface changes.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import type {
  PermissionAllow,
  PermissionAllowPlace,
  PermissionAllowSubject,
} from "@traycer/protocol/host/permission-allows/contracts";
import { botIdSchema } from "@traycer/protocol/host/bot/schemas";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  AutoModeHostGate,
  AutoModeUnsupportedLine,
} from "@/components/settings/panels/permissions/auto-mode-host-gate";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import {
  usePermissionAllowRemoveMutation,
  usePermissionAllowRemoveRuleMutation,
  usePermissionAllowsQuery,
} from "@/hooks/auto-mode/use-permission-allows";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { useChatSearchTaskTitles } from "@/hooks/chats/use-chat-search-task-titles";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostClient } from "@/lib/host";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { basenameOfPath } from "@/lib/path";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const REMOVED_NOTE = "Removed. The agent may ask you next time.";
const REMOVED_ALWAYS_NOTE =
  "Removed from this conversation. A rule you saved may still allow it.";

type ChatAllow = Extract<PermissionAllow, { kind: "chat" }>;
type RuleAllow = Extract<PermissionAllow, { kind: "rule" }>;

/**
 * Settings ▸ Permissions ▸ Allowed: every "Allow in this chat" and "Always
 * allow" rule still live on this host, newest first, each with Remove.
 */
export function AllowedTab(props: {
  /** Opens the Rules tab, or `null` where this page has none. */
  readonly onViewRules: (() => void) | null;
}): ReactNode {
  return (
    <AutoModeHostGate
      method="permissionAllows.list"
      unsupported={
        <AutoModeUnsupportedLine>
          This host doesn&apos;t list allowed actions yet. Update it to see and
          remove them.
        </AutoModeUnsupportedLine>
      }
    >
      {(hostId) => (
        <AllowedList hostId={hostId} onViewRules={props.onViewRules} />
      )}
    </AutoModeHostGate>
  );
}

/**
 * One grid per row from `sm`. The first two columns are shares of the row; the
 * last two never shrink below their content (time is `nowrap`, Remove is the
 * same button in every row), which is also what lines them up from row to row:
 * the header holds an invisible Remove button so its `auto` track matches. On a phone the first two cells take
 * the whole row, and the time and Remove share the last line while they fit:
 * Remove wraps below the time, never over it.
 */
const ROW_GRID =
  "sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(max-content,0.5fr)_auto]";

function AllowedList(props: {
  readonly hostId: string | null;
  readonly onViewRules: (() => void) | null;
}): ReactNode {
  const query = usePermissionAllowsQuery();
  // The body is mounted on `permissionAllows.list`, and `permissionAllows.remove`
  // is its own optional method. The BOOLEAN form is safe here: the tab only
  // exists because the list answered `true`, so a manifest for this host is
  // recorded.
  const canRemove = useHostSupportsMethod(
    props.hostId,
    "permissionAllows.remove",
  );
  // A host without `removeRule` predates rules and lists none; the row hides
  // Remove rather than offering a button that cannot work.
  const canRemoveRule = useHostSupportsMethod(
    props.hostId,
    "permissionAllows.removeRule",
  );
  useRefetchOnWindowFocus(query.refetch);
  const [note, setNote] = useState<string | null>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  // The removed row's button took focus with it; the note is where it goes.
  useEffect(() => {
    if (note !== null) noteRef.current?.focus();
  }, [note]);
  const taskTitles = useChatSearchTaskTitles();
  const hostId = useRequesterHostId(useHostClient());
  const effectiveHostId = useEffectiveHostId();
  const navigate = useNavigate();
  const { close } = useSystemTabModalActions();
  const data = query.data;
  const readFailure = query.isError ? (
    <HostReadFailure
      scope="picked"
      error={query.error}
      form="notice"
      retry={null}
    >
      <p className="px-1 text-ui-sm text-warning-foreground">
        Couldn&apos;t read what&apos;s allowed on this host. Reopen Settings to
        try again.
      </p>
    </HostReadFailure>
  ) : null;
  if (data === undefined) return readFailure;
  const openChat =
    hostId === null
      ? null
      : (allow: ChatAllow): void => {
          close();
          openChatSearchResult(
            navigate,
            {
              hostId,
              epicId: allow.taskId,
              chatId: allow.chatId,
              messageId: null,
            },
            { effectiveHostId, now: Date.now() },
          );
        };
  return (
    <div className="flex flex-col gap-4">
      {data.complete && data.allows.length === 0 ? (
        <div className="flex flex-col items-start gap-3 px-1 text-ui-sm text-muted-foreground">
          <p>
            No saved approvals for this host. Auto mode also uses built-in
            rules.
          </p>
          {props.onViewRules === null ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={props.onViewRules}
            >
              View rules
            </Button>
          )}
        </div>
      ) : null}
      {/* A failed re-read keeps the rows already loaded; the window-focus
          re-read recovers it. */}
      {readFailure}
      {data.complete || query.isError ? null : (
        <p
          role="status"
          className="flex gap-1.5 px-1 text-ui-sm text-muted-foreground"
        >
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          <span>Still checking this host&apos;s conversations…</span>
        </p>
      )}
      {canRemove || data.allows.length === 0 ? null : (
        <p className="px-1 text-ui-sm text-muted-foreground">
          This host can&apos;t remove allowed actions. Update it to remove them.
        </p>
      )}
      {/* Mounted empty so the note is announced when it appears. */}
      <p
        ref={noteRef}
        role="status"
        tabIndex={-1}
        className="px-1 text-ui-sm text-muted-foreground empty:hidden"
      >
        {note}
      </p>
      {data.allows.length === 0 ? null : (
        <div
          role="table"
          aria-label="Allowed without asking"
          className="overflow-clip rounded-lg border border-border/60 bg-card/40"
        >
          <div
            role="row"
            className={cn(
              "hidden border-b border-border/60 px-4 py-2 text-ui-xs text-muted-foreground sm:grid",
              ROW_GRID,
            )}
          >
            <span role="columnheader">Action</span>
            <span role="columnheader">Conversation</span>
            <span role="columnheader">Allowed</span>
            <span role="columnheader" className="flex justify-end">
              <span className="sr-only">Remove</span>
              <Button
                type="button"
                variant="muted-outline"
                size="xs"
                disabled
                tabIndex={-1}
                aria-hidden
                className="invisible"
              >
                Remove
              </Button>
            </span>
          </div>
          {data.allows.map((allow) =>
            allow.kind === "chat" ? (
              <ChatAllowRow
                key={`chat:${allow.requestId}`}
                allow={allow}
                taskTitle={taskTitles.get(allow.taskId) ?? null}
                onOpen={openChat}
                onNote={setNote}
                canRemove={canRemove}
              />
            ) : (
              <RuleAllowRow
                key={`rule:${allow.ruleId}`}
                allow={allow}
                onNote={setNote}
                canRemove={canRemoveRule}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function subjectKindLabel(subject: PermissionAllowSubject): string {
  switch (subject.kind) {
    case "command":
      return "Command";
    case "edit":
      return "Edit";
    case "tool":
      return subject.toolName;
  }
}

/** The subject's text as the settled card words it; `""` for a tool with no input. */
function subjectText(subject: PermissionAllowSubject): string {
  switch (subject.kind) {
    case "command":
      return subject.command;
    case "edit": {
      const last = subject.paths.at(-1) ?? "";
      return subject.paths.length <= 1
        ? last
        : `${subject.paths.slice(0, -1).join(", ")} and ${last}`;
    }
    case "tool":
      return subject.inputSummary;
  }
}

function familyNote(allow: ChatAllow): string | null {
  if (allow.alsoCovers === 0) return null;
  // The family the host counts takes in agents started after the allow too,
  // so the note names who it covers rather than how many there are now.
  return allow.fromAgentChat
    ? "Also covers the conversation that started this agent and all its agents, now and later."
    : "Also covers the agents working with it, now and later.";
}

/**
 * Where a command is allowed; `null` when the host names no place (a file
 * edit or other tool, whose subject says it). `anywhere` is the one wording
 * that differs: a rule holds anywhere in its repo, a chat pass in its chat.
 */
function placeLine(
  place: PermissionAllowPlace | undefined,
  anywhere: string,
): string | null {
  if (place === undefined) return null;
  switch (place.kind) {
    case "folder":
      return place.rel === "" ? "In the repo root" : `In ${place.rel}`;
    case "path":
      return `In ${place.path}`;
    case "anywhere":
      return anywhere;
  }
}

/** One row's four cells; each kind of allow fills the second and the last. */
function AllowedRowShell(props: {
  readonly subject: PermissionAllowSubject;
  readonly always: boolean;
  readonly notes: ReadonlyArray<string>;
  readonly allowedAt: string;
  readonly conversation: ReactNode;
  readonly remove: ReactNode;
}): ReactNode {
  const label = subjectKindLabel(props.subject);
  const text = subjectText(props.subject);
  const allowedAt = Date.parse(props.allowedAt);
  return (
    <div
      role="row"
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/40 px-4 py-3 last:border-b-0 sm:grid sm:items-stretch sm:gap-y-0",
        ROW_GRID,
      )}
    >
      <div
        role="cell"
        className="flex w-full min-w-0 flex-col gap-0.5 sm:w-auto"
      >
        <div className="flex min-h-5 items-center gap-1.5 text-ui-xs text-muted-foreground">
          <span>{label}</span>
          {props.always ? (
            <Badge variant="muted" size="xs">
              Always allowed
            </Badge>
          ) : null}
        </div>
        {text.length > 0 ? (
          <code className="font-mono text-ui-xs break-all text-foreground">
            {text}
          </code>
        ) : null}
        {props.notes.map((note) => (
          <p
            key={note}
            className="mt-0.5 text-ui-xs break-all text-muted-foreground"
          >
            {note}
          </p>
        ))}
      </div>
      <div
        role="cell"
        className="flex w-full min-w-0 flex-col text-foreground sm:w-auto"
      >
        {props.conversation}
      </div>
      <div
        role="cell"
        className="self-center text-ui-xs leading-5 whitespace-nowrap text-muted-foreground sm:self-start"
      >
        {Number.isNaN(allowedAt) ? null : <AllowedTime at={allowedAt} />}
      </div>
      <div role="cell" className="ml-auto flex justify-end sm:-mt-0.5 sm:ml-0">
        {props.remove}
      </div>
    </div>
  );
}

function RemoveButton(props: {
  readonly subject: PermissionAllowSubject;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onClick: () => void;
}): ReactNode {
  const text = subjectText(props.subject);
  return (
    <Button
      type="button"
      variant="muted-outline"
      size="xs"
      disabled={props.disabled || props.pending}
      aria-label={`Remove: ${text.length > 0 ? text : subjectKindLabel(props.subject)}`}
      onClick={props.onClick}
    >
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Remove
    </Button>
  );
}

function ChatAllowRow(props: {
  readonly allow: ChatAllow;
  readonly taskTitle: string | null;
  /** `null` while the host's id is not known: the title is not a link then. */
  readonly onOpen: ((allow: ChatAllow) => void) | null;
  readonly onNote: (note: string | null) => void;
  readonly canRemove: boolean;
}): ReactNode {
  const { allow, onOpen, onNote } = props;
  const remove = usePermissionAllowRemoveMutation();
  const title =
    allow.chatTitle === "" ? "Untitled conversation" : allow.chatTitle;
  // A bot's conversation has no chat tile to open, and no task name.
  const bot = botIdSchema.safeParse(allow.taskId).success;
  const family = familyNote(allow);
  const place = placeLine(allow.place, "In this conversation only");
  const notes = [
    ...(place === null ? [] : [place]),
    ...(allow.always
      ? ["Removing it here doesn't change your saved rules."]
      : []),
  ];
  return (
    <AllowedRowShell
      subject={allow.subject}
      always={allow.always}
      notes={notes}
      allowedAt={allow.allowedAt}
      conversation={
        <>
          {onOpen === null || bot ? (
            <span className="truncate text-ui-sm text-foreground">{title}</span>
          ) : (
            <Button
              type="button"
              variant="link"
              size="inline"
              className="max-w-full min-w-0 shrink justify-start font-normal text-current"
              onClick={() => onOpen(allow)}
            >
              <span className="truncate">{title}</span>
            </Button>
          )}
          {props.taskTitle === null || bot ? null : (
            <div className="truncate text-ui-xs text-muted-foreground">
              {props.taskTitle}
            </div>
          )}
          {family === null ? null : (
            <p className="mt-1 text-ui-xs text-muted-foreground">{family}</p>
          )}
        </>
      }
      remove={
        <RemoveButton
          subject={allow.subject}
          disabled={!props.canRemove}
          pending={remove.isPending}
          onClick={() => {
            onNote(null);
            remove
              .mutateAsync({
                taskId: allow.taskId,
                chatId: allow.chatId,
                requestId: allow.requestId,
              })
              .then(
                (response) => {
                  if (response.removed) {
                    onNote(allow.always ? REMOVED_ALWAYS_NOTE : REMOVED_NOTE);
                  }
                },
                // The mutation's own toast reports the failure; the row stays.
                () => {},
              );
          }}
        />
      }
    />
  );
}

function RuleAllowRow(props: {
  readonly allow: RuleAllow;
  readonly onNote: (note: string | null) => void;
  readonly canRemove: boolean;
}): ReactNode {
  const { allow, onNote } = props;
  const remove = usePermissionAllowRemoveRuleMutation();
  const place = placeLine(allow.place, "Anywhere in this repo");
  // A synced rule's repo is `<host>/<owner>/<name>`, shown whole; an older host sends no
  // `synced` and gets no scope note, since it cannot say.
  return (
    <AllowedRowShell
      subject={allow.subject}
      always
      notes={place === null ? [] : [place]}
      allowedAt={allow.allowedAt}
      conversation={
        <>
          <TooltipWrapper
            label={allow.synced === true ? allow.repo : null}
            side="top"
            sideOffset={4}
            align="start"
          >
            <span className="truncate text-ui-sm text-foreground">
              Every conversation in{" "}
              {allow.synced === true ? allow.repo : basenameOfPath(allow.repo)}
            </span>
          </TooltipWrapper>
          {allow.synced === undefined ? null : (
            <div className="truncate text-ui-xs text-muted-foreground">
              {allow.synced ? "On all your computers" : "This computer only"}
            </div>
          )}
        </>
      }
      remove={
        props.canRemove ? (
          <RemoveButton
            subject={allow.subject}
            disabled={false}
            pending={remove.isPending}
            onClick={() => {
              onNote(null);
              remove.mutateAsync({ ruleId: allow.ruleId }).then(
                (response) => {
                  if (response.removed) onNote(REMOVED_NOTE);
                },
                // The mutation's own toast reports the failure; the row stays.
                () => {},
              );
            }}
          />
        ) : null
      }
    />
  );
}

/** "Allowed 4m ago" on a phone, where the column header is hidden. */
function AllowedTime(props: { readonly at: number }): ReactNode {
  // The shared 60s tick, so "4m ago" ages without a refetch.
  const time = useRelativeTimestamp(props.at);
  const inSentence =
    time === "Yesterday" || time === "Just now" ? time.toLowerCase() : time;
  return (
    <>
      <span className="sm:hidden">Allowed {inSentence}</span>
      <span className="hidden sm:inline">{time}</span>
    </>
  );
}

import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  connectorMentionNameUpdateSchema,
  type ConnectorMentionChoice,
  type ConnectorMentionNameResponse,
  type ConnectorMentionNameUpdate,
} from "@traycer/protocol/environment/connector-mentions";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { normalizeConnectorMentionName } from "@traycer/protocol/environment/connector-mention-text";
import {
  BotConnectorSettingsError,
  sendBotConnectorRead,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";
import type {
  MentionListing,
  MentionService,
  MentionWorkspace,
  MentionProvider,
} from "./mention-model";

interface NameEdit {
  readonly workspace: MentionWorkspace;
  readonly provider: MentionProvider;
  readonly version: string;
  readonly text: string;
  readonly error: string | null;
}

interface Names {
  readonly unsaved: boolean;
  readonly stamp: string;
  readonly editing: NameEdit | null;
  readonly accepted: ReadonlyMap<string, NameEdit>;
  readonly failed: ReadonlySet<string>;
}

function initial(stamp: string): Names {
  return {
    stamp,
    unsaved: false,
    editing: null,
    accepted: new Map(),
    failed: new Set(),
  };
}

function writeFor(
  bot: ConnectorBotKey,
  edit: NameEdit,
): ConnectorMentionNameUpdate | null {
  const { provider, version, text, workspace } = edit;
  const parsed = connectorMentionNameUpdateSchema.safeParse({
    ...bot,
    provider,
    version,
    mentionName: text,
    installKey: workspace.installKey,
    scopeKey: workspace.scopeKey,
  });
  return parsed.success ? parsed.data : null;
}

function answersName(reason: unknown): boolean {
  return (
    reason instanceof BotConnectorSettingsError &&
    (reason.failure.kind === "mention_taken" || reason.failure.kind === "stale")
  );
}

type NameTarget = Pick<NameEdit, "provider" | "workspace">;

function targetService(edit: NameTarget, services: readonly MentionService[]) {
  return services.find(
    (service) =>
      service.provider === edit.provider &&
      service.choice?.names?.some(
        (target) =>
          target.workspaceKey === edit.workspace.workspaceKey &&
          target.installKey === edit.workspace.installKey &&
          target.scopeKey === edit.workspace.scopeKey,
      ),
  );
}

export interface MentionNames {
  readonly editing: NameEdit | null;
  readonly failed: ReadonlySet<string>;
  readonly pending: boolean;
  /** A name is being read for editing, and nothing can leave it yet. */
  readonly opening: boolean;
  readonly dirty: boolean;
  readonly unsaved: boolean;
  readonly reportUnsaved: () => Promise<boolean>;
  readonly unavailable: boolean;
  readonly lostTarget: boolean;
  readonly editingService: MentionService | undefined;
  readonly begin: (
    service: MentionService,
    workspace: MentionWorkspace,
  ) => void;
  readonly change: (text: string) => void;
  readonly display: (workspace: MentionWorkspace) => string;
  readonly accept: () => Promise<boolean>;
  readonly mayLeave: () => Promise<boolean>;
  readonly save: () => Promise<boolean | "unread">;
  readonly discardUnavailable: () => void;
  /** Drops the accepted names; the one being edited stays. */
  readonly revert: () => void;
  /** Drops the one being edited. */
  readonly giveUp: () => void;
  readonly discardProvider: (provider: MentionProvider) => void;
}

function holdsEdit(state: Names, edit: NameEdit): boolean {
  return (
    state.editing === edit ||
    (state.editing === null && state.accepted.get(edit.workspace.id) === edit)
  );
}

function retireUnread(
  state: Names,
  unread: (provider: string) => boolean,
): Names {
  const editing =
    state.editing && unread(state.editing.provider) ? null : state.editing;
  const accepted = new Map(
    [...state.accepted].filter(([, edit]) => !unread(edit.provider)),
  );
  if (editing === state.editing && accepted.size === state.accepted.size)
    return state;
  return { ...state, accepted, editing, unsaved: true };
}

export function useMentionNames(input: {
  bot: ConnectorBotKey;
  viewer: BotConnectorViewer;
  stamp: string;
  services: readonly MentionService[];
  ready: () => boolean;
  currentRows: () => readonly MentionService[];
  unread: (provider: string) => boolean;
  unreadNow: (provider: string) => boolean;
}): MentionNames {
  const { bot, viewer, stamp, services } = input;
  function verified(target: NameTarget) {
    return (
      input.ready() && targetService(target, input.currentRows()) !== undefined
    );
  }
  const client = useQueryClient();
  const [held, setHeld] = useState(() => initial(stamp));
  const state =
    held.stamp === stamp ? retireUnread(held, input.unread) : initial(stamp);
  if (state !== held) setHeld(state);
  const update = (fn: (current: Names) => Names) =>
    setHeld((current) => (current.stamp === stamp ? fn(current) : current));
  // A retry can restore the same workspace, but never a retired edit.
  const latest = useRef(state);
  const opening = useRef<MentionWorkspace | null>(null);
  const { editing, accepted } = state;
  const edits = new Map(accepted);
  if (editing) {
    // PUT pins even the current automatic suffix. An untouched pencil or
    // a draft reverted to the loaded spelling must not become a write.
    if (writeFor(bot, editing)?.mentionName === editing.workspace.mentionName)
      edits.delete(editing.workspace.id);
    else edits.set(editing.workspace.id, editing);
  }
  const editingService =
    editing === null ? undefined : targetService(editing, services);
  const lostTarget = editing !== null && !editingService;
  const invalid =
    lostTarget ||
    [...edits.values()].some((edit) => !targetService(edit, services));
  const checking = useRef<{
    edit: NameEdit;
    result: Promise<boolean | "retired">;
    retire: () => void;
  } | null>(null);

  function recordName(
    provider: MentionProvider,
    name: ConnectorMentionNameResponse,
  ) {
    const queryKey = botConnectorQueryKeys.mentions(viewer, bot);
    function recorded<
      T extends Pick<ConnectorMentionChoice, "names"> & {
        readonly provider: MentionProvider;
      },
    >(choice: T): T {
      if (choice.provider !== provider || !choice.names) return choice;
      return {
        ...choice,
        names: choice.names.map((entry) =>
          entry.workspaceKey === name.workspaceKey
            ? {
                ...entry,
                mentionName: name.mentionName,
                workspaceLabel: name.workspaceLabel,
                followsDisplayName: name.followsDisplayName,
              }
            : entry,
        ),
      };
    }
    client.setQueryData<MentionListing>(
      queryKey,
      (listing) =>
        listing && {
          ...listing,
          mentions: listing.mentions.map(recorded),
          chatMentions: listing.chatMentions?.map(recorded) ?? null,
        },
    );
  }

  async function load(
    provider: MentionProvider,
    workspace: MentionWorkspace,
  ): Promise<ConnectorMentionNameResponse> {
    if (!workspace.workspaceKey) throw new Error("No workspace");
    const name = await client.fetchQuery(
      queryOptions({
        queryKey: botConnectorQueryKeys.mentionName(
          viewer,
          bot,
          provider,
          workspace.workspaceKey,
        ),
        meta: signInReadMeta(viewer.userId, null),
        staleTime: 0,
        retry: false,
        queryFn: async () =>
          (
            await sendBotConnectorRead(viewer, {
              op: "mention-name.get",
              query: {
                ...bot,
                provider,
                installKey: workspace.installKey,
                scopeKey: workspace.scopeKey,
              },
            })
          ).name,
      }),
    );
    if (name.workspaceKey !== workspace.workspaceKey)
      throw new Error("Workspace changed");
    return name;
  }
  const begin = useMutation({
    mutationKey: botConnectorMutationKeys.editMentionName(),
    mutationFn: async ({
      service,
      workspace,
    }: {
      service: MentionService;
      workspace: MentionWorkspace;
    }) => {
      const { provider } = service;
      const target = { provider, workspace };
      if (!verified(target)) return;
      const prior = accepted.get(workspace.id);
      if (prior) {
        if (!verified(prior)) return;
        update((current) => ({ ...current, editing: prior }));
        return;
      }
      try {
        const name = await load(provider, workspace);
        if (opening.current !== workspace || !verified(target)) return;
        recordName(provider, name);
        update((current) => ({
          ...current,
          failed: new Set(
            [...current.failed].filter((id) => id !== workspace.id),
          ),
          editing: {
            provider,
            workspace: { ...workspace, ...name },
            version: name.version,
            text: name.mentionName,
            error: null,
          },
        }));
      } catch {
        if (opening.current !== workspace) return;
        update((current) => ({
          ...current,
          failed: new Set(current.failed).add(workspace.id),
        }));
      }
    },
  });

  useLayoutEffect(() => {
    const pending = checking.current;
    if (
      pending &&
      latest.current.stamp === state.stamp &&
      pending.edit === latest.current.editing &&
      input.unread(pending.edit.provider)
    )
      pending.retire();
    latest.current = state;
    if (begin.isPending && input.unread(begin.variables.service.provider)) {
      opening.current = null;
      begin.reset();
    }
  });

  async function refuse(edit: NameEdit, reason: unknown) {
    if (!holdsEdit(latest.current, edit)) return;
    const kind =
      reason instanceof BotConnectorSettingsError ? reason.failure.kind : null;
    let revised = edit;
    let error = "Couldn’t verify name. Try again.";
    if (kind === "mention_taken")
      error =
        "Taken in " +
        connectorProviderLabel(edit.provider) +
        " · " +
        edit.workspace.workspaceLabel;
    if (kind === "stale") {
      try {
        const fresh = await load(edit.provider, edit.workspace);
        if (!holdsEdit(latest.current, edit)) return;
        if (verified(edit)) recordName(edit.provider, fresh);
        revised = {
          ...edit,
          version: fresh.version,
          workspace: { ...edit.workspace, ...fresh },
        };
        error = "Name changed. Check again.";
      } catch {
        error = "Couldn’t refresh name. Try again.";
      }
    }
    update((current) => {
      if (!holdsEdit(current, edit)) return current;
      const remaining = new Map(current.accepted);
      remaining.delete(edit.workspace.id);
      return {
        ...current,
        accepted: remaining,
        editing: { ...revised, error },
      };
    });
  }
  async function validate(edit: NameEdit): Promise<boolean> {
    const write = writeFor(bot, edit);
    if (!verified(edit)) return false;
    if (!write) {
      const error =
        normalizeConnectorMentionName(edit.text) === ""
          ? "Enter a name"
          : "Enter a valid name";
      update((current) => ({ ...current, editing: { ...edit, error } }));
      return false;
    }
    const id = edit.workspace.id;
    if (
      write.mentionName === edit.workspace.mentionName ||
      write.mentionName === accepted.get(id)?.text
    ) {
      update((current) => {
        const remaining = new Map(current.accepted);
        if (write.mentionName === edit.workspace.mentionName)
          remaining.delete(id);
        return { ...current, editing: null, accepted: remaining };
      });
      return true;
    }
    try {
      await sendBotConnectorRead(viewer, { op: "mention-name.check", write });
      if (latest.current.editing !== edit || !verified(edit)) return false;
      update((current) =>
        current.editing !== edit
          ? current
          : {
              ...current,
              editing: null,
              accepted: new Map(current.accepted).set(edit.workspace.id, {
                ...edit,
                text: write.mentionName,
                error: null,
              }),
            },
      );
      return true;
    } catch (error) {
      await refuse(edit, error);
      return false;
    }
  }
  const check = useMutation({
    mutationKey: botConnectorMutationKeys.checkMentionName(),
    mutationFn: ({
      edit,
      retired,
    }: {
      edit: NameEdit;
      retired: Promise<"retired">;
    }) => Promise.race([validate(edit), retired]),
  });
  // A pointer press outside can both dismiss the popover and change tab.
  // Both actions must wait for the same answer to this exact edit.
  function checkEdit(): Promise<boolean | "retired"> {
    if (begin.isPending) return Promise.resolve(false);
    if (!editing) return Promise.resolve(true);
    if (checking.current?.edit === editing) return checking.current.result;
    // Leaving must not wait on a check whose edit no longer exists.
    const retired = Promise.withResolvers<"retired">();
    const result = check
      .mutateAsync({ edit: editing, retired: retired.promise })
      .finally(() => {
        if (checking.current?.edit === editing) checking.current = null;
      });
    checking.current = {
      edit: editing,
      result,
      retire: () => retired.resolve("retired"),
    };
    return result;
  }

  function retire(id: string) {
    update((current) => {
      const remaining = new Map(current.accepted);
      remaining.delete(id);
      return { ...current, accepted: remaining };
    });
  }

  async function save(): Promise<boolean | "unread"> {
    let skipped = false;
    for (const [id, edit] of edits) {
      if (input.unreadNow(edit.provider)) {
        retire(id);
        skipped = true;
        continue;
      }
      const write = writeFor(bot, edit);
      if (!write || !verified(edit)) {
        retire(id);
        return false;
      }
      try {
        const { name } = await sendBotConnectorRead(viewer, {
          op: "mention-name.update",
          write,
        });
        if (name.workspaceKey !== edit.workspace.workspaceKey) {
          await refuse(edit, null);
          return false;
        }
        recordName(edit.provider, name);
        retire(id);
      } catch (error) {
        // Only an answer about the name opens it again, beside the reason.
        if (answersName(error)) await refuse(edit, error);
        else retire(id);
        return false;
      }
    }
    return skipped ? "unread" : true;
  }
  function retain(keep: (edit: NameEdit) => boolean) {
    update((current) => ({
      ...current,
      accepted: new Map([...current.accepted].filter(([, edit]) => keep(edit))),
      editing:
        current.editing && keep(current.editing) ? current.editing : null,
    }));
  }
  return {
    editing,
    failed: state.failed,
    dirty: edits.size > 0,
    unsaved: state.unsaved,
    reportUnsaved: () => {
      update((current) => ({ ...current, unsaved: false }));
      return Promise.resolve(false);
    },
    unavailable: invalid,
    lostTarget,
    editingService,
    pending: begin.isPending || check.isPending,
    opening: begin.isPending,
    begin: (service, workspace) => {
      opening.current = workspace;
      begin.mutate({ service, workspace });
    },
    change: (text) =>
      update((current) =>
        current.editing
          ? { ...current, editing: { ...current.editing, text, error: null } }
          : current,
      ),
    display: (workspace) => {
      const draft = accepted.get(workspace.id);
      return draft && targetService(draft, services)
        ? draft.text
        : workspace.mentionName;
    },
    accept: async () => (await checkEdit()) === true,
    mayLeave: async () => (await checkEdit()) !== false,
    save,
    discardUnavailable: () =>
      retain((edit) => targetService(edit, services) !== undefined),
    revert: () =>
      update((current) => ({
        ...current,
        unsaved: false,
        accepted: new Map(),
      })),
    giveUp: () => update((current) => ({ ...current, editing: null })),
    discardProvider: (provider) => retain((edit) => edit.provider !== provider),
  };
}

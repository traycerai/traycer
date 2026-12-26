import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  HarnessModelSelection,
  ModelOption,
} from "@/components/home/data/landing-options";
import { recordBackedArtifactTileSchema as schema } from "@/stores/epics/canvas/tile-schema/artifact-tile";
import {
  ChatModelContext,
  useChatModelScope,
  useSavedModelLook,
} from "../chat-model-label";
import type { ChatModelLook } from "@/stores/epics/canvas/tile-schema/chat-model-look";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

const auth = vi.hoisted(() => ({ userId: "me" }));
const save = vi.hoisted(() =>
  vi.fn<(scope: unknown, look: ChatModelLook | undefined) => void>(),
);
afterEach(() => {
  cleanup();
  save.mockClear();
});
vi.mock("@/stores/epics/canvas/store", () => ({ saveChatModelLabel: save }));
vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: { getState: () => ({ profile: auth }) },
}));
const idle = vi.hoisted(() => new Set<() => void>());
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    idle.add(run);
    return () => {
      idle.delete(run);
    };
  },
}));
const tile = {
  type: "chat" as const,
  name: "Thread",
  instanceId: "i",
  id: "chat",
  hostId: "host",
  ownerUserId: "me",
};
const keyFor = (profileId: string | null) =>
  JSON.stringify([
    "me",
    "me",
    "task",
    "tab",
    "i",
    "chat",
    "host",
    "host",
    "claude",
    profileId,
    "m",
  ]);
const key = keyFor(null);
const modelLabel = { key, label: "Sonnet" };
const settings = { harnessId: "claude", model: "m", profileId: null };
const original = {
  node: keeping(modelLabel),
  tabId: "tab",
  epicId: "task",
  viewer: "me",
  owner: "me",
  hostId: "host",
  settings,
  authorized: true,
  stillAuthorized: () => true,
};
const selection = {
  harnessId: "claude" as const,
  modelSlug: "m",
  profileId: null,
};
const model = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "m",
  label: "New name",
  description: "What it is good at",
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: "low",
  supportedReasoningEfforts: [{ id: "low", label: "Low", description: null }],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: { ultracodeOffered: true, unrelated: "note" },
});
/** The row as the tab keeps it. */
const keptModel = {
  ...model,
  description: null,
  deprecationNotice: null,
  metadata: { ultracodeOffered: true },
};
const account = { profileId: "row", accentColor: null, label: "Work" };
/** What the tab of a chat on that account keeps. */
const kept = {
  key: keyFor("work"),
  label: "Sonnet",
  model: {
    ...keptModel,
    supportedReasoningEfforts: [
      { id: "low", label: "Kept low", description: null },
    ],
  },
  account: { ...account, label: "Kept account" },
};
/** The tile with what was saved of `look`, as the next start reads it. */
function keeping(look: ChatModelLook | undefined) {
  const saved = schema.serialize({ ...tile, modelLabel: look });
  const read = schema.parse(JSON.parse(JSON.stringify(saved)));
  if (read === null) throw new Error("the tile was dropped");
  return { ...tile, modelLabel: read.modelLabel };
}
const LISTED: Record<string, (typeof model)[]> = {
  ...Object.fromEntries(
    ["m", "another"].map((slug) => [slug, [{ ...model, slug }]]),
  ),
  // The same model under another id than some chats hold it by.
  alias: [
    { ...model, metadata: { ...model.metadata, resolvedModel: "claude-m" } },
  ],
  none: [],
};
const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude Code",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: ["supervised"],
  authStatus: "authenticated",
  availabilityPending: false,
});
/** What a chat's message box was given, and what it shows for it once its
 * lists have answered `models`. Signed out, it starts on the default account. */
function picksOf(
  raw: HarnessModelSelection,
  models: readonly ModelOption[] | undefined,
  signedOut: boolean,
) {
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "chat",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: raw,
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: "host",
  });
  store.getState().setDefaultAccount({
    hostId: "host",
    harnessId: raw.harnessId,
    profileId: "default",
  });
  store.getState().setCatalog({
    ...store.getState().catalog,
    defaultsSignedOutAccount: signedOut,
    harnesses: [HARNESS],
    models: models ?? [],
    modelsLoaded: models !== undefined,
  });
  const { selection, values } = store.getState();
  return { selection, raw: values.selection };
}
function Name(props: {
  readonly target: string;
  readonly slug: string;
  readonly profile: string | null;
  readonly pick?: string;
  readonly edited?: boolean;
  readonly signedOut?: boolean;
  /** The message box has yet to take the list. */
  readonly late?: boolean;
  /** The list is still the one of an earlier question. */
  readonly placeholder?: boolean;
  readonly accounts?: typeof account | null;
}) {
  const models = props.slug ? LISTED[props.slug] : undefined;
  const picks = picksOf(
    {
      ...selection,
      modelSlug: props.pick ?? selection.modelSlug,
      profileId: props.profile,
    },
    props.late ? undefined : models,
    props.signedOut === true,
  );
  const look = useSavedModelLook({
    ...picks,
    target: props.target,
    placeholder: props.placeholder === true,
    edited: props.edited === true,
    catalog: models && { harnessId: picks.selection.harnessId, models },
    account: props.accounts ?? null,
    accountAnswered: props.accounts !== undefined,
  });
  return (
    <>
      <span>{look.name || "unknown"}</span>
      <span data-testid="marks">
        {[
          look.model?.supportedReasoningEfforts[0]?.label ?? "no effort",
          look.account?.label ?? "no account",
          look.waiting ? "waiting" : "answered",
        ].join(", ")}
      </span>
    </>
  );
}
const marks = () => screen.getByTestId("marks").textContent;
function Chat(props: {
  readonly changes: Partial<typeof original>;
  readonly target?: string;
  readonly slug?: string;
  readonly profile?: string;
  readonly model?: string;
  readonly shown?: Partial<Parameters<typeof Name>[0]>;
  readonly accounts?: typeof account | null;
}) {
  const profile = props.profile ?? null;
  const scope = useChatModelScope({
    ...original,
    settings: {
      ...settings,
      model: props.model ?? settings.model,
      profileId: profile,
    },
    ...props.changes,
  });
  return (
    <ChatModelContext value={scope}>
      <Name
        profile={profile}
        target={props.target ?? "host"}
        slug={props.slug ?? ""}
        pick={props.model}
        accounts={props.accounts}
        {...props.shown}
      />
    </ChatModelContext>
  );
}

it("round trips a display string and discards a malformed hint without dropping the tab", () => {
  const saved = schema.serialize({ ...tile, modelLabel });
  expect(schema.parse(saved)).toMatchObject({ modelLabel });
  expect(schema.parse({ ...tile, modelLabel: { key, label: [] } })).toEqual(
    tile,
  );
});
it("round trips the model's marks, and keeps the name of marks it cannot read", () => {
  const look = { ...modelLabel, model: keptModel, account };
  const saved = schema.serialize({ ...tile, modelLabel: look });
  expect(schema.parse(JSON.parse(JSON.stringify(saved)))).toMatchObject({
    modelLabel: look,
  });
  for (const unread of [
    { model: { ...keptModel, supportedReasoningEfforts: "low" } },
    { account: { ...account, label: "" } },
    {
      model: {
        ...keptModel,
        supportedReasoningEfforts: Array.from({ length: 200 }, (_, index) => ({
          id: String(index),
          label: "A level with quite a long name",
          description: null,
        })),
      },
    },
  ])
    expect(
      schema.parse({ ...tile, modelLabel: { ...look, ...unread } }),
    ).toEqual({ ...tile, modelLabel });
});
it("shows the kept marks until each list answers, and then only the answer", () => {
  const node = keeping(kept);
  const chat = { changes: { node }, profile: "work" };
  const { rerender } = render(<Chat {...chat} />);
  expect(marks()).toBe("Kept low, Kept account, waiting");
  rerender(<Chat {...chat} accounts={account} />);
  expect(marks()).toBe("Kept low, Work, waiting");
  rerender(<Chat {...chat} accounts={null} />);
  expect(marks()).toBe("Kept low, no account, waiting");
  rerender(<Chat {...chat} slug="m" />);
  expect(marks()).toBe("Low, Kept account, answered");
  for (const late of [true, false]) {
    rerender(<Chat {...chat} slug="another" shown={{ late }} />);
    expect(marks()).toBe("no effort, Kept account, answered");
  }
  rerender(<Chat {...chat} changes={{ node, viewer: "guest" }} />);
  expect(marks()).toBe("no effort, no account, waiting");
});
it.each([
  {
    answer: "renames the account",
    lists: { accounts: account },
    next: ["Sonnet", "Kept low, Work, waiting"],
  },
  {
    answer: "removes the account",
    lists: { accounts: null },
    next: ["Sonnet", "Kept low, no account, waiting"],
  },
  {
    answer: "no longer has the model",
    lists: { slug: "another" },
    next: ["m", "no effort, Kept account, waiting"],
  },
  {
    answer: "has neither any more",
    lists: { slug: "another", accounts: null },
    next: ["m", "no effort, no account, waiting"],
  },
])(
  "starts the next time without what a list's answer took: $answer",
  ({ lists, next }) => {
    const changes = { node: keeping(kept) };
    render(<Chat changes={changes} profile="work" {...lists} />);
    idle.forEach((run) => run());
    expect(save).toHaveBeenCalledOnce();
    cleanup();

    const node = keeping(save.mock.lastCall?.[1]);
    render(<Chat changes={{ node }} profile="work" />);
    expect(screen.getByText(next[0])).toBeTruthy();
    expect(marks()).toBe(next[1]);
    expect(idle.size).toBe(0);
  },
);
it.each(["m[1m]", "claude-m", "claude-m[1m]"])(
  "keeps the row of a model the list has under another id than %s",
  (slug) => {
    render(<Chat changes={{}} model={slug} slug="alias" />);
    expect(screen.getByText("New name")).toBeTruthy();
    idle.forEach((run) => run());
    expect(save).toHaveBeenCalledOnce();
    cleanup();

    const node = keeping(save.mock.lastCall?.[1]);
    const { rerender } = render(<Chat changes={{ node }} model={slug} />);
    expect(screen.getByText("New name")).toBeTruthy();
    expect(marks()).toBe("Low, no account, waiting");
    rerender(<Chat changes={{ node }} model={slug} slug="alias" />);
    expect(marks()).toBe("Low, no account, answered");
    expect(idle.size).toBe(0);
  },
);
it.each([
  { answer: "a list with no model at all", slug: "none", placeholder: false },
  { answer: "the list before its own", slug: "another", placeholder: true },
])("keeps what it has on $answer", ({ slug, placeholder }) => {
  const changes = { node: keeping(kept) };
  const shown = { placeholder };
  render(<Chat changes={changes} profile="work" slug={slug} shown={shown} />);
  expect(idle.size).toBe(0);
});
it.each([
  { answer: "a changed account", shown: { profile: "personal" } },
  { answer: "the default account", shown: { signedOut: true } },
])("keeps nothing that $answer has for the chat's own", ({ shown }) => {
  render(
    <Chat
      changes={{ node: keeping(kept) }}
      profile="work"
      slug="another"
      accounts={account}
      shown={shown}
    />,
  );
  expect(idle.size).toBe(0);
});
it("keeps no account for a chat on this computer's own sign-in, which can be another by then", () => {
  render(<Chat changes={{}} slug="m" accounts={account} />);
  expect(marks()).toBe("Low, Work, answered");
  idle.forEach((run) => run());
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    key,
    label: "New name",
    model: keptModel,
  });
  cleanup();

  const node = keeping({ ...kept, key });
  render(<Chat changes={{ node }} />);
  expect(marks()).toBe("Kept low, no account, waiting");
});
it.each([{ slug: "other" }, { harnessId: "codex" as const }])(
  "keeps the name alone where the kept row is another model's: %o",
  (other) => {
    const model = { ...kept.model, ...other };
    const node = keeping({ ...kept, model });
    render(<Chat changes={{ node }} profile="work" />);
    expect(screen.getByText("Sonnet")).toBeTruthy();
    expect(marks()).toBe("no effort, Kept account, waiting");
  },
);
it("uses the exact label only for the same owner, session, computer and account", () => {
  const { rerender } = render(<Chat changes={{}} />);
  expect(screen.getByText("Sonnet")).toBeTruthy();
  for (const changes of [
    { authorized: false },
    { viewer: "guest" },
    { owner: "guest" },
    { epicId: "another" },
    { tabId: "other" },
    { node: { ...original.node, instanceId: "new" } },
    { settings: { ...settings, model: "new" } },
  ]) {
    rerender(<Chat changes={changes} />);
    expect(screen.queryByText("Sonnet")).toBeNull();
  }
  rerender(<Chat changes={{}} profile="personal" />);
  expect(screen.getByText("m")).toBeTruthy();
  rerender(<Chat changes={{}} target="other" />);
  expect(screen.getByText("unknown")).toBeTruthy();
});
it("drops both the saved name and the slug when the catalogue omits the model", () => {
  const { rerender } = render(<Chat changes={{}} />);
  expect(screen.getByText("Sonnet")).toBeTruthy();
  rerender(<Chat changes={{}} slug="another" />);
  expect(screen.getByText("unknown")).toBeTruthy();
  rerender(<Chat changes={{}} profile="personal" slug="another" />);
  expect(screen.getByText("unknown")).toBeTruthy();
});

it("cancels a late write and learns only an exact answer", () => {
  const { rerender, unmount } = render(<Chat changes={{}} slug="m" />);
  expect(screen.getByText("New name")).toBeTruthy();
  rerender(<Chat changes={{}} slug="m" target="other" />);
  expect(idle.size).toBe(0);
  rerender(<Chat changes={{}} slug="m" />);
  idle.forEach((run) => run());
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ tabId: "tab", instanceId: "i" }),
    { key, label: "New name", model: keptModel },
  );
  unmount();
});

it.each([
  { accounts: undefined, learned: { account: kept.account } },
  { accounts: account, learned: { account } },
  { accounts: null, learned: {} },
])(
  "learns the model's row beside account $accounts",
  ({ accounts, learned }) => {
    const changes = { node: keeping(kept) };
    render(
      <Chat changes={changes} profile="work" slug="m" accounts={accounts} />,
    );
    idle.forEach((run) => run());
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      key: kept.key,
      label: "New name",
      model: keptModel,
      ...learned,
    });
  },
);

it("writes nothing where the tab already keeps the answer", () => {
  const node = keeping({
    key: kept.key,
    label: "New name",
    model: keptModel,
    account,
  });
  render(
    <Chat changes={{ node }} profile="work" slug="m" accounts={account} />,
  );
  expect(idle.size).toBe(0);
});

it("rechecks authority and account if the catalogue write is already queued", () => {
  let allowed = true;
  render(<Chat changes={{ stillAuthorized: () => allowed }} slug="m" />);
  expect(idle.size).toBe(1);
  allowed = false;
  idle.forEach((run) => run());
  allowed = true;
  auth.userId = "other";
  idle.forEach((run) => run());
  auth.userId = "me";
  expect(save).not.toHaveBeenCalled();
});

it("shows the explicit choice before its catalogue answers without learning a name", () => {
  const node = {
    ...original.node,
    modelLabel: { ...modelLabel, model: keptModel, account },
  };
  function Edited() {
    const scope = useChatModelScope({ ...original, node });
    return (
      <ChatModelContext value={scope}>
        <Name target="host" profile={null} slug="" pick="edited-id" edited />
      </ChatModelContext>
    );
  }
  render(<Edited />);
  expect(screen.getByText("edited-id")).toBeTruthy();
  expect(marks()).toBe("no effort, no account, answered");
  expect(idle.size).toBe(0);
});

it.each([false, true])(
  "shows an authorized edit without a saved model, retained %s",
  (retained) => {
    function Edited() {
      const scope = useChatModelScope({
        ...original,
        settings: null,
        current: retained ? { ...settings, model: "retained-id" } : null,
      });
      return (
        <ChatModelContext value={scope}>
          <Name
            target="host"
            profile={null}
            slug=""
            pick="retained-id"
            edited={!retained}
          />
        </ChatModelContext>
      );
    }
    render(<Edited />);
    expect(screen.getByText("retained-id")).toBeTruthy();
    expect(idle.size).toBe(0);
  },
);

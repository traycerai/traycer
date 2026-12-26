import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { recordBackedArtifactTileSchema as schema } from "@/stores/epics/canvas/tile-schema/artifact-tile";
import {
  ChatModelContext,
  useChatModelScope,
  useSavedModelName,
} from "../chat-model-label";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";

const auth = vi.hoisted(() => ({ userId: "me" }));
afterEach(cleanup);
const save = vi.hoisted(() => vi.fn());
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
const key = JSON.stringify([
  "me",
  "me",
  "task",
  "tab",
  "i",
  "chat",
  "host",
  "host",
  "claude",
  null,
  "m",
]);
const modelLabel = { key, label: "Sonnet" };
const settings = { harnessId: "claude", model: "m", profileId: null };
const original = {
  node: { ...tile, modelLabel },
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
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
});
function Name(props: {
  readonly target: string;
  readonly slug: string;
  readonly profile: string | null;
  readonly edit?: string;
  readonly retained?: boolean;
}) {
  const pick = {
    ...selection,
    modelSlug: props.edit ?? selection.modelSlug,
    profileId: props.profile,
  };
  const label = useSavedModelName({
    target: props.target,
    selection: pick,
    raw: pick,
    placeholder: false,
    edited: !!props.edit && !props.retained,
    catalog: props.slug
      ? { harnessId: "claude", models: [{ ...model, slug: props.slug }] }
      : undefined,
  });
  return <span>{label || "unknown"}</span>;
}
function Chat(props: {
  readonly changes: Partial<typeof original>;
  readonly target?: string;
  readonly slug?: string;
  readonly profile?: string;
}) {
  const profile = props.profile ?? null;
  const scope = useChatModelScope({
    ...original,
    settings: { ...settings, profileId: profile },
    ...props.changes,
  });
  return (
    <ChatModelContext value={scope}>
      <Name
        profile={profile}
        target={props.target ?? "host"}
        slug={props.slug ?? ""}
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

it("cancels a late write, ignores an alias and learns only an exact answer", () => {
  const { rerender, unmount } = render(<Chat changes={{}} slug="m" />);
  expect(screen.getByText("New name")).toBeTruthy();
  rerender(<Chat changes={{}} slug="alias" />);
  expect(idle.size).toBe(0);
  rerender(<Chat changes={{}} slug="m" />);
  rerender(<Chat changes={{}} slug="m" target="other" />);
  expect(idle.size).toBe(0);
  rerender(<Chat changes={{}} slug="m" />);
  idle.forEach((run) => run());
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ tabId: "tab", instanceId: "i" }),
    { key, label: "New name" },
  );
  unmount();
});

it("rechecks authority and account if the catalogue write is already queued", () => {
  save.mockClear();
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
  function Edited() {
    const scope = useChatModelScope(original);
    return (
      <ChatModelContext value={scope}>
        <Name target="host" profile={null} slug="" edit="edited-id" />
      </ChatModelContext>
    );
  }
  render(<Edited />);
  expect(screen.getByText("edited-id")).toBeTruthy();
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
            edit="retained-id"
            retained={retained}
          />
        </ChatModelContext>
      );
    }
    render(<Edited />);
    expect(screen.getByText("retained-id")).toBeTruthy();
    expect(idle.size).toBe(0);
  },
);

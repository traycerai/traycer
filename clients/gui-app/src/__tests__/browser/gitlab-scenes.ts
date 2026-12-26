import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import type { ConnectorListWorld } from "./connector-list-world";

type GitlabBot = NonNullable<GitlabBotResponse["bot"]>;

/** A bot on GitLab under one name, hearing every project. */
function onGitlab(name: string, differs: Partial<GitlabBot>): GitlabBot {
  const ending = differs.ending ?? "-acme";
  return {
    state: "on",
    base: name,
    ending,
    version: "00000000-0000-4000-8000-000000000072",
    names: [
      {
        username: `${name}${ending}`,
        scope: "group",
        scopeId: "7",
        scopeLabel: "acme",
        url: "https://gitlab.com/acme",
      },
    ],
    mentions: "all",
    missing: [],
    failure: null,
    ...differs,
  };
}

const ACCOUNT = "sam-acme";
const MANY = 1_240;

/** The states of a GitLab connection, by the name the page's address gives. */
export function gitlabScenes(
  world: ConnectorListWorld,
): Readonly<Record<string, () => void>> {
  const { gitlab } = world;
  const connected = (bots: number, change: () => void) => (): void => {
    world.connect("gitlab", ACCOUNT, bots);
    gitlab.bots = bots;
    change();
  };
  const picked = (...names: readonly string[]) =>
    gitlab.pick(...names.map((name) => `acme/${name}`));
  return {
    gitlab: connected(3, () => undefined),
    gitlabBots: connected(3, () => {
      world.connectedBy = "Sam Rivera";
      world.gitlabBots = [
        onGitlab("release", {}),
        onGitlab("triage", {
          missing: [{ projectId: "4", label: "acme/docs", reason: "role" }],
        }),
        onGitlab("support", { state: "adding", names: [], version: null }),
      ];
    }),
    gitlabTriggers: connected(1, () => {
      world.firstBotName = "Release notes";
      world.gitlabBots = [onGitlab("release-notes", { ending: "-acme-2" })];
      world.botDetails = {
        lastEvent: {
          at: new Date(new Date().setHours(14, 22, 0, 0)).toISOString(),
          chatId: "chat-0",
          deliveryId: "delivery-1",
        },
        triggers: Array.from({ length: 8 }, (_, index) => ({
          bindingId: `binding-${String(index)}`,
          line: `Project ${String(index + 1)} · Merge request opened`,
        })),
      };
    }),
    gitlabFirst: connected(0, () => undefined),
    gitlabTwo: connected(3, () => picked("web", "api")),
    gitlabThree: connected(3, () => picked("web", "api", "docs")),
    gitlabGroup: connected(3, () => {
      picked();
      gitlab.pickedGroups = new Set(["1"]);
    }),
    gitlabRefused: connected(3, () => {
      picked("web", "api", "docs");
      gitlab.shown = {
        refused: [{ id: "4", name: "acme/docs", reason: "role" }],
      };
    }),
    gitlabStopped: connected(3, () => {
      gitlab.shown = { stopped: [{ id: "2", name: "acme/api" }] };
    }),
    gitlabAdding: connected(3, () => {
      gitlab.shown = { progress: { done: 40, total: 112 } };
    }),
    gitlabLimit: connected(3, () => {
      gitlab.shown = { left: { total: MANY, connected: 1_000 } };
    }),
    gitlabMany: connected(3, () => {
      gitlab.more = true;
      gitlab.projects = [
        ...gitlab.projects,
        ...Array.from({ length: 88 }, (_, index) => ({
          id: String(100 + index),
          name: `platform/service-${String(index + 1)}`,
        })),
      ];
      picked("web", "api");
    }),
    gitlabNone: connected(3, () => {
      gitlab.projects = [];
      gitlab.groups = [];
    }),
    gitlabUnread: connected(3, () => {
      gitlab.trouble = "unread";
    }),
    gitlabUnsaved: connected(3, () => {
      gitlab.trouble = "unsaved";
    }),
    gitlabChanged: connected(3, () => {
      picked("web");
      gitlab.trouble = "changed";
    }),
    gitlabUnlinked: connected(3, () => {
      gitlab.linked = false;
    }),
    gitlabUnnamedLink: connected(3, () => {
      gitlab.username = null;
    }),
    gitlabEnded: connected(3, () => {
      world.change("gitlab", { ended: true });
    }),
  };
}

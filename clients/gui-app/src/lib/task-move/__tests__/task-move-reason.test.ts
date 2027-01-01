import { describe, expect, it } from "vitest";
import type {
  TaskMove,
  TaskMovePreviewResponse,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
} from "../task-move-facts";
import { taskMoveReason, type BlockedMove } from "../task-move-reason";
import { baseMove, INPUTS, MOVE_ID } from "./task-move-fixtures";

interface ReasonOptions {
  readonly refusals: readonly TaskMoveRefusalCode[];
  readonly move: TaskMove | null;
  readonly failed: boolean;
  readonly sourceAdmin: boolean;
  readonly planHandle: string | null;
  readonly choices: MoveChoices;
  readonly sourceAdmins: readonly string[];
  readonly sourceCanEdit: boolean;
  readonly sourceEditors: readonly string[];
  readonly targetAdmins: readonly string[];
  readonly targetAdmin: boolean;
  readonly targetCanEdit: boolean;
  readonly localNotInPersonal: boolean;
  readonly sharingReachable: boolean;
}

function reasonFor(inputs: MoveInputs, overrides: Partial<ReasonOptions>) {
  const { choices, ...context } = overrides;
  return taskMoveReason(
    buildMoveOverview(inputs, choices ?? INITIAL_MOVE_CHOICES),
    {
      viewerUserId: inputs.viewerUserId,
      names: new Map([...inputs.names, ["env-acme", INPUTS.teamName]]),
      sourceAdmin: false,
      targetAdmin: true,
      targetCanEdit: true,
      localNotInPersonal: true,
      sharingReachable: true,
      planHandle: null,
      move: null,
      refusals: [],
      failed: false,
      ...context,
    },
  );
}

function withBlockers(
  blockers: TaskMovePreviewResponse["blockingChats"],
  inputs: MoveInputs,
): MoveInputs {
  if (inputs.preview === null) throw new Error("expected fixture preview");
  return { ...inputs, preview: { ...inputs.preview, blockingChats: blockers } };
}

const [api, notes, pool, scratch] = INPUTS.chats;

const refusalCases: ReadonlyArray<{
  readonly code: TaskMoveRefusalCode;
  readonly expected: Partial<BlockedMove>;
}> = [
  {
    code: "NOT_OWNER",
    expected: {
      title: "Only the owner can move it",
      detail: "You don’t own this task.",
      retry: false,
      ways: [
        {
          title: "Ask the owner to move it",
          detail: "They can do it from Sharing or from History.",
          action: null,
        },
      ],
    },
  },
  {
    code: "ADMIN_REQUIRED",
    expected: {
      title: "Only an admin of the owning team can move it",
      detail: "You need an Admin seat there.",
      retry: false,
      ways: [
        {
          title: "Ask an admin to move it",
          detail: "They can do it from Sharing or from History.",
          action: null,
        },
      ],
    },
  },
  {
    code: "SEAT_REQUIRED",
    expected: {
      title: "You can’t add tasks to Acme Platform",
      detail: "It takes an Editor or Admin seat.",
      retry: false,
      ways: [
        {
          title: "Ask an admin for an Editor seat",
          detail: "An admin of Acme Platform can change your seat.",
          action: null,
        },
      ],
    },
  },
  {
    code: "PLAN_REQUIRED",
    expected: {
      title: "Acme Platform has no paid plan",
      detail: "A team needs one to own tasks.",
      retry: false,
      ways: [
        {
          title: "Start a plan for Acme Platform",
          detail: "An admin of the team can do it.",
          action: null,
        },
      ],
    },
  },
  {
    code: "CO_OWNER_OUTSIDE_TEAM",
    expected: {
      title: "A co-owner isn’t in Acme Platform",
      detail: "Every owner has to be in the team.",
      retry: true,
      ways: [
        {
          title: "Add the co-owner to Acme Platform",
          detail: "They keep access after the move.",
          action: "Open team members",
        },
        {
          title: "Remove them as owner",
          detail: "They may lose access after the move.",
          action: "Open Sharing",
        },
      ],
    },
  },
  {
    code: "TASK_MOVING",
    expected: {
      title: "A move or request is in progress",
      detail: "Only one move can run at a time.",
      retry: false,
      ways: [],
    },
  },
  {
    code: "TASK_LOCAL_ONLY",
    expected: {
      title: "The task isn’t in the cloud yet",
      detail: "A move works with the copy in the cloud.",
      retry: true,
      ways: [
        {
          title: "Open the task once",
          detail: "Then check again.",
          action: "Open task",
        },
      ],
    },
  },
  {
    code: "TOO_MANY_CHATS",
    expected: {
      title: "It’s too large to move",
      detail: "A move can take 1,000 chats.",
      retry: true,
    },
  },
  {
    code: "CHAT_NOT_MOVABLE",
    expected: {
      title: "A bot can’t move right now",
      detail: "Check again to find out which bot.",
      retry: true,
      ways: [],
    },
  },
  {
    code: "FEATURE_OFF",
    expected: {
      title: "Moving tasks isn’t available yet",
      detail: "It isn’t turned on yet.",
      retry: false,
      ways: [
        {
          title: "Share it with Acme Platform",
          detail: "The team can work in it, and you stay the owner.",
          action: "Open Sharing",
        },
      ],
    },
  },
  {
    code: "UNKNOWN",
    expected: {
      title: "The task can’t move right now",
      detail: "We couldn’t find out why.",
      retry: true,
      ways: [
        {
          title: "Try again in a few minutes",
          detail: "If it keeps happening, contact support.",
          action: "Contact support",
        },
      ],
    },
  },
];

describe("task move reasons", () => {
  it.each(refusalCases)(
    "maps $code to its reason and ordered ways out",
    ({ code, expected }) => {
      expect(reasonFor(INPUTS, { refusals: [code] })).toMatchObject({
        kind: "blocked",
        code,
        ...expected,
      });
    },
  );

  it("puts the ownership refusal ahead of other refusals", () => {
    const refusals: readonly TaskMoveRefusalCode[] = [
      "MOVE_ENDED",
      "NOT_RECIPIENT",
      "CANCEL_NOT_ALLOWED",
      "UNKNOWN",
      "FEATURE_OFF",
      "CHAT_NOT_MOVABLE",
      "TOO_MANY_CHATS",
      "TARGET_HOST_INVALID",
      "TASK_LOCAL_ONLY",
      "TASK_MOVING",
      "CO_OWNER_OUTSIDE_TEAM",
      "PLAN_REQUIRED",
      "SEAT_REQUIRED",
      "ADMIN_REQUIRED",
      "NOT_OWNER",
    ];
    expect(reasonFor(INPUTS, { refusals })).toMatchObject({
      code: "NOT_OWNER",
    });
  });

  it("adds a Plans action only when the plan handle is available", () => {
    expect(
      reasonFor(INPUTS, {
        refusals: ["PLAN_REQUIRED"],
        planHandle: "plans/acme",
      }),
    ).toMatchObject({
      ways: [{ action: { label: "Open Plans", handle: "plans/acme" } }],
    });
  });

  it("shows FEATURE_OFF sharing only for a Personal to team move", () => {
    const teamToPerson: MoveInputs = {
      ...INPUTS,
      direction: "team-to-person",
      teamName: "Personal",
    };
    expect(
      reasonFor(teamToPerson, { refusals: ["FEATURE_OFF"] }),
    ).toMatchObject({ code: "FEATURE_OFF", ways: [] });
  });

  it("names admins for source and team invite permissions", () => {
    expect(
      reasonFor(INPUTS, {
        refusals: ["ADMIN_REQUIRED"],
        sourceAdmins: ["Ari", "Bea"],
      }),
    ).toMatchObject({
      ways: [
        {
          title: "Ask Ari or Bea to move it",
          detail: "They are the team’s admins.",
        },
      ],
    });
    expect(
      reasonFor(INPUTS, {
        refusals: ["SEAT_REQUIRED"],
        targetAdmins: ["Bea"],
      }),
    ).toMatchObject({
      ways: [
        {
          title: "Ask Bea for an Editor seat",
          detail: "Bea is Acme Platform’s admin.",
        },
      ],
    });
  });

  it("uses server-wide feature wording and hides unavailable Sharing", () => {
    expect(
      reasonFor(INPUTS, {
        refusals: ["FEATURE_OFF"],
        sharingReachable: false,
      }),
    ).toMatchObject({
      detail: "It isn’t turned on yet.",
      ways: [{ action: null }],
    });
  });

  it("hides destination actions when the viewer cannot invite or configure it", () => {
    expect(
      reasonFor(INPUTS, {
        refusals: ["CO_OWNER_OUTSIDE_TEAM"],
        targetAdmin: false,
        targetAdmins: ["Bea"],
      }),
    ).toMatchObject({
      ways: [
        { title: "Ask Bea to add the co-owner to Acme Platform", action: null },
        { action: "Open Sharing" },
      ],
    });
    expect(
      reasonFor({ ...INPUTS, targets: [] }, { targetCanEdit: false }),
    ).toMatchObject({
      code: "no-target",
      ways: [{ action: null }, { action: null }],
    });
  });

  const changedCases: ReadonlyArray<{
    readonly code: TaskMoveRefusalCode;
    readonly line: string;
  }> = [
    { code: "CANCEL_NOT_ALLOWED", line: "This move can't be cancelled now." },
    {
      code: "NOT_RECIPIENT",
      line: "Only the person asked can answer this request.",
    },
    { code: "MOVE_ENDED", line: "This move has already ended." },
  ];

  it.each(changedCases)(
    "returns an inline changed-state sentence for $code",
    ({ code, line }) => {
      expect(reasonFor(INPUTS, { refusals: [code] })).toEqual({
        kind: "changed",
        line,
      });
    },
  );

  it("keeps TARGET_HOST_INVALID inline at the computer select", () => {
    expect(reasonFor(INPUTS, { refusals: ["TARGET_HOST_INVALID"] })).toEqual({
      kind: "computer",
      error: "That computer can’t be used. Pick another one.",
    });
  });

  it("keeps on-target-computer inline at the computer select", () => {
    const input = withBlockers(
      [{ chatId: "c-api", reason: "on-target-computer" }],
      INPUTS,
    );
    expect(reasonFor(input, { refusals: ["CHAT_NOT_MOVABLE"] })).toEqual({
      kind: "computer",
      error:
        "Find the p99 regression already runs on build-box-01. Pick another one.",
    });
  });

  it("names both the bot and child chat when the child is already on target", () => {
    const child = {
      ...api,
      chatId: "c-api-child-target",
      title: "Latency trace",
      parentChatId: api.chatId,
    };
    const input = withBlockers(
      [{ chatId: child.chatId, reason: "on-target-computer" }],
      { ...INPUTS, chats: [...INPUTS.chats, child] },
    );
    expect(reasonFor(input, { refusals: ["CHAT_NOT_MOVABLE"] })).toMatchObject({
      kind: "computer",
      error:
        "The chat “Latency trace” of Find the p99 regression already runs on build-box-01. Pick another one.",
    });
  });

  it("keeps an unticked private oversized chat neutral when a shared bot has its ID", () => {
    const privateChat = {
      ...scratch,
      chatId: "shared-id",
      title: "Private oversized",
    };
    const sharedChat = {
      ...api,
      chatId: "shared-id",
      title: "Colleague’s healthy bot",
      ownerUserId: "user-priya",
      isPrivate: false,
    };
    const input = withBlockers(
      [
        {
          chatId: privateChat.chatId,
          reason: "too-large",
          historyBytes: 4_000_000,
        },
      ],
      { ...INPUTS, chats: [privateChat, sharedChat] },
    );
    expect(reasonFor(input, {})).toMatchObject({
      kind: "blocked",
      title: "A chat can’t move",
      ways: [
        {
          title: "Try again in a few minutes",
          detail: "If it keeps happening, contact support.",
          action: "Contact support",
        },
      ],
    });
    expect(
      buildMoveOverview(input, INITIAL_MOVE_CHOICES).ready.plan,
    ).toBeNull();
    expect(
      reasonFor(
        {
          ...input,
          chats: [
            { ...sharedChat, ownerUserId: INPUTS.viewerUserId },
            { ...privateChat, ownerUserId: INPUTS.environmentId },
          ],
        },
        {},
      ),
    ).toMatchObject({
      code: "too-large",
      ways: [
        { action: { label: "Keep with me", chatId: sharedChat.chatId } },
        {
          action: {
            label: "Open bot",
            chat: { ownerUserId: INPUTS.viewerUserId },
          },
        },
      ],
    });
  });

  const keep = (root: typeof api) => ({
    title: `Keep ${root.title} with you`,
    detail: "It becomes private to you and stays on MacBook Pro.",
    action: { label: "Keep with me" as const, chatId: root.chatId },
  });
  const chatCases: ReadonlyArray<{
    readonly blocker: TaskMovePreviewResponse["blockingChats"][number];
    readonly code: TaskMovePreviewResponse["blockingChats"][number]["reason"];
    readonly title: string;
    readonly detail: string;
    readonly ways: BlockedMove["ways"];
  }> = [
    {
      blocker: { chatId: "c-api", reason: "no-synced-copy" },
      code: "no-synced-copy",
      title: "Find the p99 regression has no saved copy",
      detail: "It’s on MacBook Pro.",
      ways: [
        {
          title: "Turn on MacBook Pro",
          detail: "The bot is saved when it’s on. Then check again.",
          action: null,
        },
        {
          title: "Delete Find the p99 regression",
          detail: "The bot and all its chats are gone for everyone.",
          action: { label: "Open bot", chat: api },
        },
        keep(api),
      ],
    },
    {
      blocker: { chatId: "c-api", reason: "kind-unsettled" },
      code: "kind-unsettled",
      title: "Find the p99 regression hasn’t finished saving",
      detail: "The move needs a complete copy of it.",
      ways: [
        {
          title: "Turn on MacBook Pro",
          detail: "Keep it on until the bot is saved. Then check again.",
          action: null,
        },
        keep(api),
      ],
    },
    {
      blocker: { chatId: "c-notes", reason: "transfer-open" },
      code: "transfer-open",
      title: "Write the summary hasn’t arrived yet",
      detail: "It’s still on its way to MacBook Pro from the last move.",
      ways: [
        {
          title: "Turn on MacBook Pro",
          detail: "The bot arrives when it’s on. Then check again.",
          action: null,
        },
        keep(notes),
      ],
    },
    {
      blocker: { chatId: "c-notes", reason: "repair-open" },
      code: "repair-open",
      title: "Write the summary’s saved copy is being repaired",
      detail: "It can move when that is finished.",
      ways: [
        {
          title: "Keep MacBook Pro on",
          detail: "Then check again.",
          action: null,
        },
        keep(notes),
      ],
    },
    {
      blocker: { chatId: "c-notes", reason: "quarantined" },
      code: "quarantined",
      title: "Write the summary’s saved copy is being repaired",
      detail: "It can move when that is finished.",
      ways: [
        {
          title: "Keep MacBook Pro on",
          detail: "Then check again.",
          action: null,
        },
        keep(notes),
      ],
    },
    {
      blocker: { chatId: "c-api", reason: "owner-clash" },
      code: "owner-clash",
      title: "Find the p99 regression can’t move",
      detail: "The bot’s identity is already in use.",
      ways: [
        {
          title: "Make yours private",
          detail: "It stays with you. Then check again.",
          action: { label: "Open bot", chat: api },
        },
      ],
    },
    {
      blocker: { chatId: "c-notes", reason: "unknown" },
      code: "unknown",
      title: "Write the summary can’t move right now",
      detail: "We couldn’t find out why.",
      ways: [
        {
          title: "Try again in a few minutes",
          detail: "If it keeps happening, contact support.",
          action: "Contact support",
        },
        keep(notes),
      ],
    },
  ];

  it.each(chatCases)(
    "maps chat blocker $code",
    ({ blocker, code, title, detail, ways }) => {
      const input = withBlockers([blocker], INPUTS);
      const result = reasonFor(input, {});
      expect(result).toMatchObject({
        kind: "blocked",
        code,
        title,
        detail,
        retry: true,
        ways,
      });
    },
  );

  it("offers Delete based on ownership and source-team edit permission", () => {
    const blocked = (ownerUserId: string) =>
      withBlockers([{ chatId: api.chatId, reason: "no-synced-copy" }], {
        ...INPUTS,
        direction: "team-to-team",
        sourceEnvironmentId: "env-old",
        chats: [{ ...api, ownerUserId }],
      });
    const team = blocked("env-old");
    const allowed = {
      ways: [
        { action: null },
        {
          title: "Delete Find the p99 regression",
          action: { label: "Open bot" },
        },
      ],
    };
    const ask = (name: string) => ({
      ways: [
        { action: null },
        {
          title: `Ask ${name} to delete Find the p99 regression`,
          action: null,
        },
      ],
    });
    expect(reasonFor(blocked(INPUTS.viewerUserId), {})).toMatchObject({
      ways: [...allowed.ways, keep(api)],
    });
    expect(
      reasonFor(blocked("user-priya"), { sourceCanEdit: true }),
    ).toMatchObject(ask("Priya Shah"));
    expect(reasonFor(team, { sourceCanEdit: true })).toMatchObject(allowed);
    expect(reasonFor(team, { sourceCanEdit: false })).toMatchObject(
      ask("an admin or editor"),
    );
    expect(
      reasonFor(team, { sourceAdmins: ["Ari"], sourceEditors: ["Bea"] }),
    ).toMatchObject(ask("Ari or Bea"));
  });

  it("gives an outdated source its own update wording", () => {
    const input = withBlockers(
      [{ chatId: "c-api", reason: "no-synced-copy" }],
      {
        ...INPUTS,
        sources: INPUTS.sources.map((source) =>
          source.hostId === api.hostId
            ? { hostId: source.hostId, label: source.label, state: "outdated" }
            : source,
        ),
      },
    );
    expect(reasonFor(input, {})).toMatchObject({
      code: "no-synced-copy",
      detail: "It’s on MacBook Pro, where Traycer is too old.",
      ways: [
        {
          title: "Update Traycer on MacBook Pro",
          detail: "The bot is saved after the update. Then check again.",
        },
        { title: "Delete Find the p99 regression" },
        keep(api),
      ],
    });
  });

  it("names the bot and opens its oversized child chat", () => {
    const child = {
      ...api,
      chatId: "c-api-child",
      title: "Long trace details",
      parentChatId: "c-api",
    };
    const inputs: MoveInputs = { ...INPUTS, chats: [...INPUTS.chats, child] };
    const input = withBlockers(
      [{ chatId: child.chatId, reason: "too-large", historyBytes: 4_000_000 }],
      inputs,
    );
    const childWay = {
      title: "Delete the chat “Long trace details”",
      detail: "The rest of the bot can move then.",
      action: { label: "Open chat", chat: child },
    };
    expect(reasonFor(input, {})).toMatchObject({
      code: "too-large",
      title: "A chat of Find the p99 regression is too long",
      detail: "“Long trace details” has more history than a move can take.",
      ways: [keep(api), childWay],
    });
  });

  it("prioritizes missing copies over oversized chats", () => {
    const input = withBlockers(
      [
        { chatId: "c-api", reason: "too-large", historyBytes: 4_000_000 },
        { chatId: "c-notes", reason: "no-synced-copy" },
      ],
      INPUTS,
    );
    expect(reasonFor(input, {})).toMatchObject({
      code: "no-synced-copy",
      title: "Write the summary has no saved copy",
    });
  });

  it.each(["c-api", "person@example.test"])(
    "falls back when a chat title is an identifier: %s",
    (title) => {
      const input = withBlockers([{ chatId: "c-api", reason: "unknown" }], {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) =>
          chat.chatId === "c-api" ? { ...chat, title } : chat,
        ),
      });
      expect(reasonFor(input, {})).toMatchObject({
        title: "This bot can’t move right now",
        ways: [
          { title: "Try again in a few minutes", action: "Contact support" },
          {
            title: "Keep This bot with you",
            action: { label: "Keep with me", chatId: api.chatId },
          },
        ],
      });
    },
  );

  it("keeps an offline personal answer in the review and blocks an offline team bot", () => {
    const offlinePersonal = withBlockers(
      [{ chatId: "c-pool", reason: "no-synced-copy" }],
      INPUTS,
    );
    expect(
      buildMoveOverview(offlinePersonal, INITIAL_MOVE_CHOICES).ready.missing,
    ).toMatchObject([{ kind: "choice", root: { chatId: "c-pool" } }]);
    expect(reasonFor(offlinePersonal, {})).toBeNull();

    const teamInput: MoveInputs = {
      ...offlinePersonal,
      direction: "team-to-team",
      teamName: "Next team",
      environmentId: "env-next",
      sourceEnvironmentId: "env-acme",
      chats: [{ ...pool, ownerUserId: "env-acme" }],
    };
    expect(reasonFor(teamInput, {})).toMatchObject({
      code: "no-synced-copy",
      title: "Compare pool sizes has no saved copy",
      detail: "It’s on Mac mini, which is off.",
    });
  });

  it("keeps private choices editable while a shared blocker stops the move", () => {
    const input = withBlockers(
      [
        { chatId: "c-scratch", reason: "no-synced-copy" },
        { chatId: "c-api", reason: "no-synced-copy" },
      ],
      INPUTS,
    );
    expect(reasonFor(input, {})).toMatchObject({
      code: "no-synced-copy",
      title: "Find the p99 regression has no saved copy",
    });
    expect(
      reasonFor(input, {
        choices: {
          ...INITIAL_MOVE_CHOICES,
          privateTicked: new Set(["c-scratch"]),
        },
      }),
    ).toMatchObject({
      code: "no-synced-copy",
      title: "Find the p99 regression has no saved copy",
    });
    const privateOnly = withBlockers(
      [{ chatId: "c-scratch", reason: "no-synced-copy" }],
      INPUTS,
    );
    expect(reasonFor(privateOnly, {})).toBeNull();
    expect(
      reasonFor(privateOnly, {
        choices: {
          ...INITIAL_MOVE_CHOICES,
          privateTicked: new Set(["c-scratch"]),
        },
      }),
    ).toBeNull();
  });

  it.each([
    ["Alpha", "Beta", "Only one copy can move"],
    ["Alpha", api.chatId, "Only one copy can move"],
    ["", api.chatId, "Only one copy can move"],
    ["Alpha", "Alpha", "Only one Alpha can move"],
  ])(
    "names duplicate bots consistently for %s and %s",
    (firstTitle, secondTitle, expected) => {
      const first = { ...api, title: firstTitle, ownerUserId: "user-priya" };
      const second = { ...api, title: secondTitle, ownerUserId: "user-other" };
      for (const chats of [
        [first, second],
        [second, first],
      ]) {
        const input = withBlockers(
          [{ chatId: api.chatId, reason: "owner-clash" }],
          { ...INPUTS, chats },
        );
        expect.soft(reasonFor(input, {})).toMatchObject({ title: expected });
      }
    },
  );

  it("offers Take it back only after a choice matches two bots", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected fixture preview");
    const chats = [
      { ...scratch, chatId: "same-id", title: "Your private bot" },
      {
        ...api,
        chatId: "same-id",
        title: "Priya’s shared bot",
        ownerUserId: "user-priya",
      },
    ];
    const input: MoveInputs = {
      ...INPUTS,
      chats,
      preview: {
        ...preview,
        blockingChats: [{ chatId: "same-id", reason: "owner-clash" }],
      },
    };
    expect(reasonFor(input, {})).toMatchObject({
      code: "owner-clash",
      title: "A chat can’t move",
      detail: "We couldn’t tell which chat has the problem.",
      ways: [
        { title: "Try again in a few minutes", action: "Contact support" },
      ],
    });
    expect(
      reasonFor(input, {
        choices: {
          ...INITIAL_MOVE_CHOICES,
          privateTicked: new Set(["same-id"]),
        },
      }),
    ).toMatchObject({
      code: "owner-clash",
      title: "Your choice for Your private bot fits two bots",
      ways: [
        {
          title: "Take that choice back",
          action: { label: "Take it back", chatId: "same-id" },
        },
      ],
    });

    const sharedBots: MoveInputs = {
      ...input,
      chats: [
        {
          ...notes,
          chatId: "other-id",
          title: "Priya’s shared bot",
          ownerUserId: "user-priya",
        },
        { ...api, chatId: "other-id", title: "Your shared bot" },
      ],
      preview: {
        ...preview,
        blockingChats: [{ chatId: "other-id", reason: "owner-clash" }],
      },
    };
    expect(reasonFor(sharedBots, {})).toMatchObject({
      ways: [
        {
          title: "Make yours private",
          action: { label: "Open bot", chat: sharedBots.chats[1] },
        },
      ],
    });
  });

  it("offers request cancellation only to its requester or source admin", () => {
    const requested = baseMove({
      from: { kind: "team", environmentId: "env-old" },
      state: "requested",
      to: { kind: "personal", userId: "user-priya" },
      requestedByUserId: "user-me",
    });
    expect(reasonFor(INPUTS, { move: requested })).toMatchObject({
      code: "TASK_MOVING",
      title: "A request is waiting",
      detail: "Waiting for Priya Shah to accept this task.",
      ways: [
        {
          title: "Wait for the answer, or cancel the request",
          action: { label: "Cancel request", moveId: MOVE_ID },
        },
      ],
    });
    const otherRequester = baseMove({
      ...requested,
      requestedByUserId: "user-priya",
    });
    expect(reasonFor(INPUTS, { move: otherRequester })).toMatchObject({
      ways: [{ title: "Wait for the answer", action: null }],
    });
    expect(
      reasonFor(INPUTS, { move: otherRequester, sourceAdmin: true }),
    ).toMatchObject({
      ways: [
        {
          title: "Wait for the answer, or cancel the request",
          action: { label: "Cancel request" },
        },
      ],
    });
  });

  it("uses the team destination when the requester isn’t supplied", () => {
    expect(
      reasonFor(INPUTS, { move: baseMove({ requestedByUserId: null }) }),
    ).toMatchObject({ detail: "This task is moving to Acme Platform." });
  });
  it.each([
    ["user-me", "You"],
    ["user-priya", "Priya Shah"],
  ])("names the requester %s moving to Personal", (requestedByUserId, name) => {
    const move = baseMove({
      from: { kind: "team", environmentId: "env-old" },
      to: { kind: "personal", userId: "user-me" },
      requestedByUserId,
    });
    expect(reasonFor(INPUTS, { move })).toMatchObject({
      code: "TASK_MOVING",
      title: "It’s already moving",
      detail: `${name} started a move to Personal.`,
      ways: [{ title: "Follow that move", action: "Show the move" }],
    });
  });

  it("keeps a lone team-owned identity clash neutral", () => {
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("expected preview");
    const teamOwned: MoveInputs = {
      ...INPUTS,
      direction: "team-to-team",
      environmentId: "env-next",
      sourceEnvironmentId: "env-acme",
      chats: [{ ...api, ownerUserId: "env-acme" }],
      preview: {
        ...preview,
        blockingChats: [{ chatId: api.chatId, reason: "owner-clash" }],
      },
    };
    const atTarget = {
      ...api,
      ownerUserId: INPUTS.environmentId,
      isPrivate: false,
    };
    const ticked = { ...api, isPrivate: true };
    expect(
      reasonFor(
        { ...INPUTS, chats: [ticked, atTarget], preview: teamOwned.preview },
        {
          choices: {
            ...INITIAL_MOVE_CHOICES,
            privateTicked: new Set([api.chatId]),
          },
        },
      ),
    ).toBeNull();
    expect(reasonFor(teamOwned, {})).toMatchObject({
      code: "owner-clash",
      title: "Find the p99 regression can’t move",
      ways: [{ title: "Contact support", action: "Contact support" }],
    });
  });

  it("uses team and Personal no-computer fallbacks", () => {
    const noTargets: MoveInputs = { ...INPUTS, targets: [] };
    expect(reasonFor(noTargets, {})).toMatchObject({
      code: "no-target",
      title: "Acme Platform has no computer yet",
      ways: [
        {
          title: "Connect a computer to Acme Platform",
          action: "Connect a computer",
        },
        {
          title: "Create a sandbox for Acme Platform",
          action: "Open Sandboxes",
        },
      ],
    });
    const personal: MoveInputs = {
      ...noTargets,
      direction: "team-to-person",
      teamName: "Personal",
    };
    expect(reasonFor(personal, {})).toMatchObject({
      code: "no-target",
      title: "You have no computer in Personal yet",
      ways: [
        {
          title: "Connect a computer to Personal",
          action: "Connect a computer",
        },
      ],
    });
    const notEnrolled: MoveInputs = {
      ...personal,
      notInPersonal: ["Mac mini"],
    };
    expect(reasonFor(notEnrolled, {})).toMatchObject({
      code: "no-target",
      title: "Mac mini isn’t in Personal yet",
      detail: "It’s on. Add it to Personal so your bots can run there.",
      ways: [{ title: "Move Mac mini to Personal", action: "Open Settings" }],
    });
  });

  it("offers Contact support after a failed check", () => {
    expect(reasonFor(INPUTS, { failed: true })).toMatchObject({
      code: "check-failed",
      title: "We couldn’t check this move",
      detail: "Nothing has changed.",
      retry: true,
      ways: [
        {
          title: "Check your connection, then check again",
          action: "Contact support",
        },
      ],
    });
  });

  it("only links Personal enrollment for a known local computer", () => {
    const personal: MoveInputs = {
      ...INPUTS,
      direction: "team-to-person",
      teamName: "Personal",
      targets: [],
      notInPersonal: ["Mac mini"],
    };
    expect(reasonFor(personal, { localNotInPersonal: false })).toMatchObject({
      ways: [{ action: null }],
    });
    expect(reasonFor(personal, { localNotInPersonal: true })).toMatchObject({
      ways: [{ action: "Open Settings" }],
    });
  });

  it("counts moving chats and lists the largest tree first", () => {
    const root = { ...api, ownerUserId: "env-old" };
    const small = { ...notes, ownerUserId: "env-old" };
    const children = Array.from({ length: 1000 }, (_, index) => ({
      ...root,
      chatId: `child-${String(index)}`,
      title: `Child ${String(index)}`,
      parentChatId: root.chatId,
    }));
    const input: MoveInputs = {
      ...INPUTS,
      direction: "team-to-team",
      sourceEnvironmentId: "env-old",
      chats: [small, root, ...children],
    };
    expect(reasonFor(input, { refusals: ["TOO_MANY_CHATS"] })).toMatchObject({
      code: "TOO_MANY_CHATS",
      title: "It’s too large to move",
      detail: "A move can take 1,000 chats.",
      excess: "1,002 chats would move: 2 too many",
      ways: [
        {
          title: root.title,
          detail: "1,001 chats",
          action: { label: "See chats", chat: root },
        },
        {
          title: small.title,
          detail: "1 chat",
          action: { label: "See chats", chat: small },
        },
      ],
    });
  });

  it("keeps the size limit inline when only selected private or undecided offline chats exceed it", () => {
    const requiredRoot = { ...api, chatId: "required-root" };
    const requiredChildren = Array.from({ length: 999 }, (_, index) => ({
      ...api,
      chatId: `required-child-${String(index)}`,
      parentChatId: requiredRoot.chatId,
    }));
    const privateRoot = {
      ...scratch,
      chatId: "selected-private",
      isPrivate: true,
    };
    const privateInputs: MoveInputs = {
      ...INPUTS,
      chats: [requiredRoot, ...requiredChildren, privateRoot],
    };
    expect(
      reasonFor(privateInputs, {
        refusals: ["TOO_MANY_CHATS"],
        choices: {
          ...INITIAL_MOVE_CHOICES,
          privateTicked: new Set([privateRoot.chatId]),
        },
      }),
    ).toMatchObject({ kind: "inline" });

    const offlineInputs: MoveInputs = {
      ...privateInputs,
      chats: [
        requiredRoot,
        ...requiredChildren,
        { ...pool, chatId: "offline" },
      ],
      sources: [{ hostId: pool.hostId, label: "Mac mini", state: "off" }],
    };
    const offline = withBlockers(
      [{ chatId: "offline", reason: "no-synced-copy" }],
      offlineInputs,
    );
    expect(reasonFor(offline, { refusals: ["TOO_MANY_CHATS"] })).toMatchObject({
      kind: "inline",
    });
  });

  it("lets a failed critical check override a permission refusal", () => {
    expect(
      reasonFor(INPUTS, { refusals: ["SEAT_REQUIRED"], failed: true }),
    ).toMatchObject({ code: "check-failed" });
  });
});

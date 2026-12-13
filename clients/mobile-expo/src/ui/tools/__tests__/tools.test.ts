import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { expect, it, vi } from "vitest";
import { browserImage, browsers } from "../browsers";
import { terminalOutput, terminals } from "../terminals";
import { skills, skillText, skillSummary } from "../skills";
import { deviceImage, simulators } from "../simulators";

function connection() {
  const controller = new AbortController();
  const streamClient = new FakeStreamClient(true);
  const sendUnary = vi.fn();
  const remote = {
    session: { sendUnary },
    streamClient,
    hostId: "host",
    userId: "user",
    signal: controller.signal,
  };
  return {
    ctx: { epicId: "task", remote },
    controller,
    sendUnary,
    streamClient,
  };
}

it("keeps a task's durable terminals and its live manager shells without duplicating registry sessions", async () => {
  const { ctx, sendUnary } = connection();
  const scope = { kind: "epic", epicId: ctx.epicId };
  const shell = {
    scope,
    sessionKind: "terminal",
    sessionId: "shell",
    currentCwd: "/work/src",
    status: "running",
    lifecycleOwner: "manager",
    activeProcessName: "zsh",
    cols: 80,
    rows: 24,
  };
  sendUnary.mockResolvedValueOnce({
    sessions: [
      shell,
      { ...shell, sessionId: "shadow", lifecycleOwner: "registry" },
      { ...shell, sessionId: "agent", sessionKind: "terminal-agent" },
      { ...shell, sessionId: "wrong", scope: { kind: "independent" } },
    ],
  });
  const record = {
    scope,
    hostId: "host",
    terminalId: "shadow",
    launch: { cwd: "/work/src" },
    manualTitle: "Preview",
  };
  sendUnary.mockResolvedValueOnce({
    coverage: "complete-fleet",
    terminals: [
      { record, runtime: { status: "dormant" } },
      {
        record: {
          ...record,
          terminalId: "shell",
          hostId: "other",
          manualTitle: "Another computer",
        },
        runtime: { status: "unknown" },
      },
    ],
  });
  const rows = await terminals(ctx, "Computer");
  expect(rows.map((row) => [row.title, row.status])).toEqual([
    ["src · zsh", "running"],
    ["Preview", "dormant"],
    ["Another computer", "unknown"],
  ]);
});

it("reads a terminal as a cache viewer and strips its replay controls", async () => {
  const { ctx, streamClient } = connection();
  const version = { major: 1, minor: 8 };
  vi.spyOn(streamClient, "getMethodSchemaVersion").mockReturnValue(version);
  const output = terminalOutput(ctx, {
    hostId: "host",
    id: "shell",
    title: "Shell",
    status: "running",
    cwd: "/project",
    grid: { cols: 80, rows: 24 },
  });
  expect(streamClient.subscribes[0].params).toMatchObject({ viewer: "cache" });
  const stream = streamClient.sessions[0];
  stream.negotiatedSchemaVersion = version;
  stream.emit(
    {
      kind: "binarySnapshot",
      sessionId: "shell",
      hasBinaryPayload: true,
      session: {
        sessionId: "shell",
        scope: { kind: "epic", epicId: ctx.epicId },
        sessionKind: "terminal",
        cwd: "/project",
        currentCwd: "/project",
        shellCommand: "zsh",
        shellArgs: [],
        cols: 80,
        rows: 24,
        status: "running",
        exitCode: null,
        createdAt: 1,
        title: null,
      },
    },
    new TextEncoder().encode("\u001b]0;title\u0007\u001b[32mDone\u001b[0m\r\n"),
  );
  await expect(output).resolves.toBe("Done\n");
  expect(stream.closed).toBe(true);
});

it("opens only this task's ready local tab in viewer mode and closes the stream on departure", async () => {
  const { ctx, controller, sendUnary, streamClient } = connection();
  sendUnary.mockResolvedValueOnce({ kind: "local-only" });
  const inventory = browsers(ctx);
  await vi.waitFor(() => expect(streamClient.sessions.length).toBe(1));
  const first = streamClient.sessions[0];
  first.negotiatedSchemaVersion = { major: 2, minor: 5 };
  const session = {
    sessionId: "s",
    scope: { kind: "epic", epicId: ctx.epicId },
    hostId: "host",
    profile: "primary",
    lastActivityAt: 1,
    runtime: { kind: "headless", revision: 1 },
    tabs: [
      {
        tabId: "t",
        title: "Preview",
        url: "https://shop.example",
        originTier: "external",
        status: "ready",
        viewed: false,
        drivenBy: [],
      },
    ],
  };
  first.emit(
    {
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [session, { ...session, scope: { kind: "independent" } }],
    },
    null,
  );
  const tabs = await inventory;
  expect(tabs.map((tab) => tab.title)).toEqual(["Preview"]);
  const image = browserImage(ctx, tabs[0]);
  expect(streamClient.subscribes[1]).toMatchObject({
    method: "browser.screencast",
    params: {
      scope: session.scope,
      role: "viewer",
      sessionId: "s",
      tabId: "t",
    },
  });
  streamClient.sessions[1].emit(
    {
      kind: "frame",
      hasBinaryPayload: true,
      sequence: 1,
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 412,
        deviceHeight: 800,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 1,
      },
    },
    Uint8Array.of(255, 216, 255, 217),
  );
  await expect(image).resolves.toBe("data:image/jpeg;base64,/9j/2Q==");
  const pending = browserImage(ctx, tabs[0]);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(streamClient.sessions.every((s) => s.closed)).toBe(true);
});

it("does not fall back to local inventory when the browser catalog refuses access", async () => {
  const { ctx, sendUnary, streamClient } = connection();
  sendUnary.mockResolvedValueOnce({ kind: "inaccessible" });
  await expect(browsers(ctx)).rejects.toThrow();
  expect(streamClient.sessions).toHaveLength(0);
});

it("groups a task's simulator sessions and respects the switch even if it changes before preview", async () => {
  const { ctx, sendUnary } = connection();
  const session = {
    epicId: ctx.epicId,
    hostId: "host",
    simulatorId: "phone",
    instanceKey: "instance",
    platform: "ios",
  };
  sendUnary
    .mockResolvedValueOnce({ enabled: true })
    .mockResolvedValueOnce({
      hostId: "host",
      packState: { kind: "ready" },
      booting: [],
      sessions: [
        session,
        { ...session, agentId: "worker" },
        { ...session, instanceKey: "other", epicId: "other" },
      ],
      simulators: [
        { simulatorId: "phone", name: "Phone", platform: "ios", version: "18" },
      ],
    })
    .mockResolvedValueOnce({ kind: "local-only" })
    .mockResolvedValueOnce({ enabled: false });
  const rows = await simulators(ctx);
  expect(rows).toMatchObject([{ name: "Phone", driven: true }]);
  if (!rows) throw new Error("Missing session");
  await expect(deviceImage(ctx, rows[0])).rejects.toThrow();
  expect(sendUnary.mock.calls.map((call) => call[0])).toEqual([
    "config.simulator.get",
    "simulator.list",
    "simulator.catalog.read",
    "config.simulator.get",
  ]);
});

it("lists only task skill files, then reads the authorized object for its heading and folded description", async () => {
  const { ctx, streamClient, sendUnary } = connection();
  const inventory = skills(ctx);
  const file = {
    kind: "file",
    folderName: "SKILL",
    title: "Skill",
    createdAt: 1,
    updatedAt: 1,
    createdManually: false,
    parentId: null,
    layout: "file",
    revision: 2,
    object: {
      sha256: "a".repeat(64),
      byteLength: 100,
      mediaType: "text/markdown",
      status: "published",
    },
  };
  streamClient.sessions[0].emit(
    {
      kind: "snapshot",
      authorityEpoch: "epoch",
      position: 0,
      basis: "cold",
      reconciledWithCloud: true,
      epicMeta: { revision: 0, meta: { title: "Task", updatedAt: 1 } },
      deletedArtifacts: [
        {
          kind: "file",
          id: "removed",
          title: "Old skill",
          artifactRoomId: null,
          deletedAt: "2026-10-18T00:00:00.000Z",
          revision: 3,
        },
      ],
      roleClaims: { revision: 0, claims: [] },
      commentThreads: [],
      hasBinaryPayload: false,
      artifactRecords: [
        { ...file, id: "removed", relativePath: "skills/retired/SKILL.md" },
        { ...file, id: "a", relativePath: "skills/preview/SKILL.md" },
        { ...file, id: "b", relativePath: "skills/preview/extra/SKILL.md" },
        { ...file, id: "c", relativePath: "other/preview/SKILL.md" },
      ],
    },
    null,
  );
  const entries = await inventory;
  expect(entries.map((item) => item.name)).toEqual(["preview"]);
  sendUnary
    .mockResolvedValueOnce({ kind: "downloading" })
    .mockResolvedValueOnce({
      kind: "text",
      text: "---\nname: preview\ndescription: >\n  A two-line\n  description.\n---\n# Mobile QA\n",
    });
  const summary = skillSummary(await skillText(ctx, entries[0]));
  expect(summary).toMatchObject({
    title: "Mobile QA",
    description: "A two-line description.",
  });
  expect(sendUnary.mock.calls[0][1]).toEqual({
    epicId: ctx.epicId,
    sha256: file.object.sha256,
    want: { kind: "text" },
  });
});

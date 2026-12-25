import { useEffect, useRef, useState } from "react";
import { File, Paths } from "expo-file-system";
import type { SandboxSetupOs } from "@/components/sandbox-setup/sandbox-setup-account";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import type { SandboxSetupFixLog } from "@/lib/sandboxes/sandbox-setup-fix-file";
import { BUILD_LOG_FILE_NAME } from "@/lib/sandboxes/sandbox-setup-fix-file-schema";
import type { SandboxSetupDraftOrigin } from "@/lib/sandboxes/sandbox-setup-origin";
import {
  configurationStageShape,
  stageProviderForShape,
  type StageConfiguration,
} from "@/lib/sandboxes/sandbox-stage-model";
import { wakeString } from "@/lib/sandboxes/sandbox-strings";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { ComputerClient } from "../../../../../client";
import {
  keepLocalFile,
  localFile,
} from "../../../../chat/composer/local-files";
import { keepNewSandbox } from "../../../../create/computers/new-sandbox";
import { useNavigator } from "../../../../shell/navigator";
import type { SandboxChoice } from "../../../../tools/sandbox";
import { useCell } from "../../cell";
import { sandboxServiceOf } from "../service";
import type { SetupStore } from "./store";

const MAX_LOG_BYTES = 64 * 1024;
const FIX_PROMPT = "The build of this environment's setup failed. Fix it.";

/** The task that offered the setup, told once the new task has started. */
export type SetupOrigin = Omit<SandboxSetupDraftOrigin, "environmentId">;

export type OpenSetupDraft = (
  message: string,
  origin: SetupOrigin | null,
  log: SandboxSetupFixLog | null,
) => void;

/**
 * Opens a new task on the start page, written and set to run on a new sandbox
 * of this environment. Null for a system while the environment's sizes are
 * not read yet, or when it has none for that system.
 */
export function useSetupDraft(
  computer: ComputerClient,
  environmentId: string | null,
): (os: SandboxSetupOs) => OpenSetupDraft | null {
  const go = useNavigator();
  const service = sandboxServiceOf(computer);
  const asked = environmentId !== null;
  const environments = useCell(asked ? service.fleet.environments : null).data;
  const catalogue = useCell(asked ? service.catalogue : null).data;
  const saved = useCell(
    environmentId === null ? null : service.defaults.of(environmentId),
  ).data;
  const userId = computer.remote?.userId ?? null;
  const environment = environments?.find(
    (row) => row.environmentId === environmentId,
  );
  return (os) => {
    if (environment === undefined || catalogue === null || userId === null)
      return null;
    const configuration: StageConfiguration =
      environment.kind === "personal"
        ? { kind: "personal" }
        : {
            kind: "team",
            teamId: environment.ownerId,
            teamName: environment.label,
          };
    const shape = configurationStageShape(
      {
        ...catalogue,
        providers: catalogue.providers.filter((provider) =>
          provider.os.includes(os),
        ),
      },
      saved?.defaults?.os === os ? saved.defaults : null,
    );
    const provider =
      shape === null ? null : stageProviderForShape(catalogue, shape);
    if (shape === null || provider === null) return null;
    const choice: SandboxChoice = {
      kind: "new",
      configuration,
      shape,
      name: "",
      wakeString: wakeString(provider.suspendFidelity),
    };
    return (message, origin, log) => {
      const id = allocateLandingDraftId();
      const drafts = useLandingDraftStore.getState();
      const installed = drafts.installLandingDraft({
        id,
        content: promptWithFileContent(message, log?.attrs ?? null),
        selection: null,
        lastTouchedAt: Date.now(),
        settings: null,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        closed: false,
        returnedSandbox: null,
        namedHostId: null,
        sandboxSetupStage: { opened: choice, picked: null },
        ...(log === null ? {} : { sandboxSetupFixFile: log.source }),
        ...(origin === null
          ? {}
          : {
              sandboxSetupOrigin: {
                ...origin,
                environmentId: environment.environmentId,
              },
            }),
        durability: "in-memory",
      });
      if (!installed) return;
      keepNewSandbox(id, { userId, choice, requestId: null, hostId: null });
      drafts.setResumeDraft(id);
      go.newTask(null);
    };
  };
}

/** The end of a build's log, as much of it as a message may carry. */
async function logText(
  store: SetupStore,
  { buildId, versionId }: SandboxSetupBuild,
): Promise<string> {
  const encoder = new TextEncoder();
  const header = `${JSON.stringify({ versionId, buildId, log: "end" })}\n\n`;
  const room = MAX_LOG_BYTES - encoder.encode(header).length;
  let before: string | null = null;
  let tail = "";
  do {
    const page = await store.readLog(buildId, before);
    tail = page.text + tail;
    const over = encoder.encode(tail).length - room;
    if (over >= 0) return header + tail.slice(over);
    ({ before } = page);
  } while (before !== null);
  return header + tail;
}

/** A failed build's log, kept on this phone as a file a message can carry. */
export async function setupFixLog(
  store: SetupStore,
  build: SandboxSetupBuild,
): Promise<SandboxSetupFixLog> {
  const nodeId = globalThis.crypto.randomUUID();
  const file = new File(Paths.cache, `${nodeId}.log`);
  let hash: string;
  try {
    await file.write(await logText(store, build));
    hash = await keepLocalFile(file);
  } finally {
    if (file.exists) file.delete();
  }
  return {
    source: {
      environmentId: store.environmentId,
      buildId: build.buildId,
      versionId: build.versionId,
      nodeId,
    },
    attrs: {
      id: nodeId,
      hash,
      fileName: BUILD_LOG_FILE_NAME,
      mediaType: "text/plain",
      size: localFile(hash).size,
      uploadState: null,
    },
  };
}

export interface FixWithAgent {
  /** Null while no task can be opened for this build. */
  readonly fixFor: (build: SandboxSetupBuild) => (() => void) | null;
  readonly pendingBuildId: string | null;
  readonly failedBuildId: string | null;
}

/**
 * Opens a new task that fixes a failed build, with its log attached. The task
 * opens only if the page is still there once the log is read, and a second
 * press drops the first one's task.
 */
export function useFixWithAgent(
  computer: ComputerClient,
  store: SetupStore,
): FixWithAgent {
  const openFor = useSetupDraft(computer, store.environmentId);
  const [press, setPress] = useState<{
    readonly buildId: string;
    readonly failed: boolean;
  } | null>(null);
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );
  const run = async (build: SandboxSetupBuild, open: OpenSetupDraft) => {
    const turn = ++latest.current;
    setPress({ buildId: build.buildId, failed: false });
    try {
      const log = await setupFixLog(store, build);
      if (turn !== latest.current) return;
      setPress(null);
      open(FIX_PROMPT, null, log);
    } catch {
      if (turn === latest.current)
        setPress({ buildId: build.buildId, failed: true });
    }
  };
  return {
    fixFor: (build) => {
      const open = openFor(build.os);
      return open === null ? null : () => void run(build, open);
    },
    pendingBuildId: press?.failed === false ? press.buildId : null,
    failedBuildId: press?.failed === true ? press.buildId : null,
  };
}

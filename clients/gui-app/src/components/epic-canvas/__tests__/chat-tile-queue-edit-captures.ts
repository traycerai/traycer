/**
 * What the module stubs of the `chat-tile-queue-edit-*` suites recorded
 * (`chat-tile-queue-edit-stubs.tsx`). Reset before each case by the harness.
 */
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  ChatComposerSideChatInput,
  ChatComposerSubmitInput,
} from "@/components/chat/composer/chat-composer";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

export const liveCloneFixture: {
  current: {
    readonly hostId: string;
    readonly spine: HostClient<HostRpcRegistry>;
    readonly directory: IHostDirectoryService;
  } | null;
} = { current: null };

/** A computer that answers the tile's reads, for a suite that needs answers. */
export const tileHostClient: { current: HostClient<HostRpcRegistry> | null } = {
  current: null,
};

/** Nobody for the connector settings, which then read nothing. */
export const NO_CONNECTOR_ACCOUNT = {
  currentAuthEra: () => ({ identity: null, credentialGeneration: 1 }),
  getRequestContextProvider: () => ({
    onChange: () => () => undefined,
    onBearerRotated: () => () => undefined,
  }),
};

export const selectorCapture: { editSessionId: string | null } = {
  editSessionId: null,
};

/**
 * The slash-command lookups the tile makes for its own send paths (next-step
 * prompts, compaction, a sent message's inline edit) pass
 * `NO_LOCAL_SLASH_COMMANDS`; the composer passes its own commands. Recording
 * the former's working directories is how the tests read where the tile looks
 * those commands up. A host that answered `agent.gui.listCommands` per
 * directory would need a request harness this suite does not have.
 */
export const tileSlashLookups: {
  workingDirectories: ReadonlyArray<string>;
  agentSkills: object | null;
}[] = [];

export const submitCapture: {
  onSubmitMessage:
    | ((input: ChatComposerSubmitInput) => boolean | Promise<boolean>)
    | null;
  onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
  mentionRoots: ReadonlyArray<string> | null;
  runWorkingDirectory: string | null;
} = {
  onSubmitMessage: null,
  onSideChat: null,
  mentionRoots: [],
  runWorkingDirectory: null,
};

/** The test can keep a create pending while the user starts a newer edit. */
interface CreateChatCall {
  readonly request: CreateChatMutationInput;
  readonly reply: PromiseWithResolvers<CreateChatResponseV12>;
}
export const createChatCapture: { calls: CreateChatCall[] } = { calls: [] };

export const createChatMutationTestState: {
  mutateAsync:
    | ((request: CreateChatMutationInput) => Promise<CreateChatResponseV12>)
    | null;
} = { mutateAsync: null };

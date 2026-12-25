import { create } from "zustand";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

const CONNECTOR_ANCHOR_PREFIX = "connector-";

/** A service in an environment, which the Connectors page is opened on. */
export interface ConnectorsPageRequest {
  readonly environmentId: string;
  readonly catalogueId: string;
  /** Also opens the choice of a bot for it. */
  readonly addToBot?: true | undefined;
  /** The act that asked: any later one of the person's drops the request. */
  readonly act: number;
}

/**
 * How long a service's row has to show up with its choice of a bot. One that
 * comes later belongs to another visit, and opens nothing by itself.
 */
const BOT_CHOICE_WAIT_MS = 10_000;

/** A service whose choice of a bot opens once its row is there. */
interface BotChoiceRequest {
  readonly request: ConnectorsPageRequest;
  readonly askedAt: number;
}

interface ConnectorsPageStore {
  /** Waits here until the environment's own pick is known. */
  readonly requested: ConnectorsPageRequest | null;
  readonly botChoice: BotChoiceRequest | null;
}

export const useConnectorsPageStore = create<ConnectorsPageStore>(() => ({
  requested: null,
  botChoice: null,
}));

/** Opens the page on a service, unless the person picks something else first. */
export function requestConnectorsPage(
  service: Omit<ConnectorsPageRequest, "act">,
): void {
  const act = useSettingsEnvironmentPickStore.getState().startFollow();
  useConnectorsPageStore.setState({ requested: { ...service, act } });
}

/** Ends `request`, and only that one. */
export function clearConnectorsPageRequest(
  request: ConnectorsPageRequest,
): void {
  useConnectorsPageStore.setState((state) =>
    state.requested === request ? { requested: null } : state,
  );
}

/** Opens the choice of a bot on the service's row, once it is there. */
export function requestBotChoice(request: ConnectorsPageRequest): void {
  useConnectorsPageStore.setState({
    botChoice: { request, askedAt: Date.now() },
  });
}

/** Whether a service's choice of a bot was asked for. Answers yes once. */
function takeBotChoiceRequest(
  environmentId: string,
  catalogueId: string | null,
): boolean {
  const { botChoice } = useConnectorsPageStore.getState();
  if (
    botChoice === null ||
    botChoice.request.environmentId !== environmentId ||
    botChoice.request.catalogueId !== catalogueId
  )
    return false;
  useConnectorsPageStore.setState({ botChoice: null });
  return (
    botChoice.request.act === useSettingsEnvironmentPickStore.getState().acts &&
    Date.now() - botChoice.askedAt < BOT_CHOICE_WAIT_MS
  );
}

/**
 * Runs `open` whenever a service's choice of a bot is asked for, and at once
 * when it already was.
 */
export function subscribeBotChoice(
  environmentId: string,
  catalogueId: string | null,
  open: () => void,
): () => void {
  const openIfAsked = (): void => {
    if (takeBotChoiceRequest(environmentId, catalogueId)) open();
  };
  openIfAsked();
  return useConnectorsPageStore.subscribe(openIfAsked);
}

/** Where a service stands on the page, as a row or as a tile. */
export function connectorAnchor(catalogueId: string): string {
  return `${CONNECTOR_ANCHOR_PREFIX}${catalogueId}`;
}

/** Runs `onReveal` whenever Settings asks to show a connector on this page. */
export function subscribeConnectorReveal(onReveal: () => void): () => void {
  return useSettingsSearchStore.subscribe((state, previous) => {
    const reveal = state.pendingReveal;
    if (
      reveal !== previous.pendingReveal &&
      reveal?.section === "mcp-servers" &&
      reveal.anchor !== null &&
      reveal.anchor.startsWith(CONNECTOR_ANCHOR_PREFIX)
    ) {
      onReveal();
    }
  });
}

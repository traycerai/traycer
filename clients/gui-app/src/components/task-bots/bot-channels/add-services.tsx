import { useId, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import type { ChannelService } from "./channel-row";

/** A service the bot isn't in yet. */
export interface AddableService {
  readonly provider: ChannelService;
  readonly disabled: boolean;
  readonly onPress: () => void;
}

const TILE_ORDER: readonly ChannelService[] = [
  "slack",
  "github",
  "linear",
  "gitlab",
  "jira",
  "discord",
  "teams",
  "telegram",
];

export function LocalChannelTiles(props: {
  readonly listed: ReadonlySet<ChannelService>;
  readonly disabled: boolean;
  readonly onPress: (provider: ChannelService) => void;
}) {
  return (
    <AddServices
      inChatService={false}
      services={TILE_ORDER.filter(
        (provider) => !props.listed.has(provider),
      ).map((provider) => ({
        provider,
        disabled: props.disabled,
        onPress: () => props.onPress(provider),
      }))}
    >
      {null}
    </AddServices>
  );
}

/** "Add" is the end of a list that scrolls: what it opens starts out of view. */
function showOpened(tiles: HTMLDivElement | null): void {
  tiles?.scrollIntoView({ block: "nearest" });
}

/**
 * A bot's services: the rows in `children`, then the ones it can be added to.
 * Those are tiles below the list while the bot is in no chat service, and wait
 * behind the list's last row, "Add", once it is in one.
 */
export function AddServices(props: {
  readonly children: ReactNode;
  readonly services: readonly AddableService[];
  readonly inChatService: boolean | null;
}): ReactNode {
  const { inChatService, services } = props;
  const [opened, setOpened] = useState(false);
  const id = useId();
  const addable = services.length > 0;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60 empty:hidden">
        {props.children}
        {addable && inChatService ? (
          <button
            type="button"
            data-add=""
            className="flex items-center gap-2 rounded-b-lg px-2 py-3.5 text-left text-ui-sm text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:gap-3.5 sm:px-3.5"
            aria-expanded={opened}
            aria-controls={opened ? id : undefined}
            onClick={() => setOpened(!opened)}
          >
            <span className="flex w-8 justify-center sm:w-9">
              <Plus aria-hidden className="size-4" />
            </span>
            Add
          </button>
        ) : null}
      </div>
      {addable && (opened || !inChatService) ? (
        <div
          ref={opened ? showOpened : undefined}
          id={id}
          role="group"
          aria-label="Add"
          className="flex min-w-0 flex-col gap-2"
        >
          {inChatService !== false ? null : (
            <span aria-hidden className="text-ui-sm text-muted-foreground">
              Add
            </span>
          )}
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(5rem,1fr))]">
            {services
              .toSorted(
                (left, right) =>
                  TILE_ORDER.indexOf(left.provider) -
                  TILE_ORDER.indexOf(right.provider),
              )
              .map(({ provider, disabled, onPress }) => (
                <ServiceTile
                  key={provider}
                  provider={provider}
                  disabled={disabled}
                  onPress={() => {
                    setOpened(false);
                    onPress();
                  }}
                />
              ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ServiceTile(props: AddableService): ReactNode {
  const name = connectorProviderLabel(props.provider);
  return (
    <button
      type="button"
      className="flex min-w-0 flex-col items-center gap-1.5 rounded-lg border border-border px-1 pt-2.5 pb-2 text-ui-sm text-foreground transition-colors outline-none hover:bg-foreground/5 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim disabled:pointer-events-none disabled:opacity-50 sm:gap-2 sm:pt-3 sm:pb-2.5 sm:only:max-w-36"
      aria-label={`Add to ${name}`}
      data-service={props.provider}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      <ConnectorMarkImage
        id={props.provider}
        className="size-4.5 sm:size-5"
        fallback={null}
      />
      {name}
    </button>
  );
}

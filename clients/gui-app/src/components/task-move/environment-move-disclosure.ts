import type { TaskMove } from "@traycer/protocol/environment/environment-operations";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import type { TaskHome } from "@/components/environments/task-environment-context";

export function moveDestinations(
  homes: readonly TaskHome[],
  source: TaskHome,
  personalDestinationId: string | undefined,
) {
  return homes.filter(
    (row) =>
      row.id !== source.id &&
      row.role === "Editor" &&
      row.capabilities.includes("read") &&
      (source.personal ||
        !row.personal ||
        (row.isDefault && row.id === personalDestinationId)),
  );
}

function providerName(value: string) {
  return value.toLowerCase() === "slack" ? "Slack" : value;
}

const names = new Intl.ListFormat("en");

function accessChanges(
  source: TaskHome,
  previousAudienceSize: number,
  { gained, lost }: { gained: readonly string[]; lost: readonly string[] },
  count: number,
) {
  const changes: string[] = [];
  if (gained.length)
    changes.push(
      `${names.format(gained)} ${gained.length === 1 ? "gains" : "gain"} access.`,
    );
  if (lost.length)
    changes.push(
      `${names.format(lost)} ${lost.length === 1 ? "loses" : "lose"} access.`,
    );
  else {
    if (previousAudienceSize > 1)
      changes.push(
        `All ${previousAudienceSize} people in ${source.name} keep access.`,
      );
    changes.push("Nobody loses it.");
  }

  if (count > 0)
    changes.push(count === 1 ? "1 chat moves." : `${count} chats move.`);
  return changes.join(" ");
}

function moveDescription(source: TaskHome, destination: TaskHome) {
  if (destination.personal) return "You pay.";
  const payer =
    source.ownerId === destination.ownerId
      ? `${destination.owner} still pays.`
      : `${destination.owner} pays.`;
  return source.role === "Editor" &&
    destination.role === "Editor" &&
    !source.personal
    ? `You can move this task because you’re an Editor in both ${source.name} and ${destination.name}. ${payer}`
    : payer;
}

/** The directory supplies labels. Only the preview knows who actually changes. */
export function moveDisclosure(
  source: TaskHome,
  destination: TaskHome,
  audience: DirectoryPage["authorized"][number]["audience"],
  preview: TaskMove,
) {
  const {
    previousAudienceSize,
    gainedReaders,
    lostReaders,
    bots,
    channels,
    payerId,
  } = preview;
  if (
    previousAudienceSize === undefined ||
    !gainedReaders ||
    !lostReaders ||
    lostReaders.length > previousAudienceSize ||
    gainedReaders.length + lostReaders.length !==
      preview.changedReaders.length ||
    payerId !== destination.ownerId ||
    (preview.pausedChannels.length > 0 && !channels)
  )
    return null;

  const gained = gainedReaders.length;
  const lost = lostReaders.length;
  const readers = previousAudienceSize + gained - lost;
  let readersLine = "";
  if (audience === "everyone")
    readersLine = `Everyone in ${destination.owner} can read the task.`;
  else if (audience === "chosen")
    readersLine = `Only the ${readers} members of ${destination.name} can read this task.`;
  else if (!preview.retainedShares.length)
    readersLine = "Only you can read it.";

  const movingBots = new Map(bots?.map((bot) => [bot.chatId, bot.name]));
  const paused = new Set(preview.pausedBots);
  for (const id of paused) {
    if (!movingBots.has(id)) movingBots.set(id, "Bot");
  }
  return {
    description: moveDescription(source, destination),
    audience: readersLine,
    changes: accessChanges(
      source,
      previousAudienceSize,
      { gained: gainedReaders, lost: lostReaders },
      preview.chats.length,
    ),
    bots: Array.from(movingBots, ([id, name]) => ({
      id,
      name,
      paused: paused.has(id),
      channels: (channels ?? [])
        .filter((c) => c.chatId === id)
        .map((c) =>
          c.label === c.provider
            ? providerName(c.provider)
            : `${providerName(c.provider)} ${c.label}`,
        )
        .join(", "),
    })),
  };
}

import type { TaskMove } from "@traycer/protocol/environment/environment-operations";
import type { DirectoryPage } from "@traycer/protocol/environment/directory";
import type { TaskHome } from "@/components/environments/task-environment-context";

function providerName(value: string) {
  return value.toLowerCase() === "slack" ? "Slack" : value;
}

function accessChanges(
  source: TaskHome,
  previousAudienceSize: number,
  { gained, lost }: { gained: number; lost: number },
  count: number,
) {
  const changes: string[] = [];
  if (gained > 0)
    changes.push(
      gained === 1
        ? "1 more person gains access."
        : `${gained} more people gain access.`,
    );
  if (lost > 0)
    changes.push(
      lost === 1 ? "1 person loses access." : `${lost} people lose access.`,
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

  return {
    description: moveDescription(source, destination),
    audience: readersLine,
    changes: accessChanges(
      source,
      previousAudienceSize,
      { gained, lost },
      preview.chats.length,
    ),
    bots: preview.pausedBots.map((id) => ({
      id,
      name: bots?.find((bot) => bot.chatId === id)?.name ?? "Bot",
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

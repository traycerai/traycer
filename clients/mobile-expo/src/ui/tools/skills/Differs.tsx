import { Group, Row } from "../../settings/controls";
import { useSettings } from "../../settings/frame";
import { useOpenProviders } from "../../settings/machine/hosts/providers";
import { useDifferences, type Named } from "./differences";

/** Which computers set the skill for themselves, and the way to where they do. */
export function Differs({ skill }: { skill: Named }) {
  const { open } = useSettings();
  const difference = useDifferences()(skill);
  if (difference === null) return null;
  const { label, hostIds } = difference;
  return (
    <Group>
      {hostIds.length === 1 ? (
        <OnOne label={label} hostId={hostIds[0]} />
      ) : (
        <Row label={label} onPress={() => open("host", null)} />
      )}
    </Group>
  );
}

function OnOne({ label, hostId }: { label: string; hostId: string }) {
  return <Row label={label} onPress={useOpenProviders(hostId)} />;
}

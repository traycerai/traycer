import { useSettings } from "../../frame";
import { MovePage } from "./index";

/** Opens the move of one computer's settings over whatever is on screen. */
export function useOpenMove(): (hostId: string, name: string) => void {
  const { present } = useSettings();
  return (hostId, name) =>
    present({
      title: `Move ${name}`,
      detents: [1],
      body: <MovePage hostId={hostId} name={name} signIn={null} />,
    });
}

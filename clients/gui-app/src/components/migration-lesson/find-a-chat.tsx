import type { ReactNode } from "react";
import { Search } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

const FIND_A_CHAT = "Find a chat";

/** The search at the end of the title of a window with a list of chats. */
export function FindAChat(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const isPhone = useIsMobileViewport();
  return (
    // The header keeps room for a close button, which is not here.
    <InputGroup
      className={
        isPhone
          ? "-mr-7 grow basis-full short-landscape:basis-0"
          : "-mr-7 grow max-sm:basis-full sm:max-w-60 sm:basis-0"
      }
    >
      <InputGroupAddon align="inline-start">
        <Search className="size-4" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={FIND_A_CHAT}
        placeholder={FIND_A_CHAT}
        // The field holds its text itself. The first word that comes without a key,
        // a dictated one, makes the window draw anew before it says so, and that
        // would put the text from before back.
        defaultValue={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
    </InputGroup>
  );
}

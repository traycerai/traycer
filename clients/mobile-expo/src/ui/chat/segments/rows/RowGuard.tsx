import { Component, type ErrorInfo, type ReactNode } from "react";
import { AppText } from "../../../parts";
import type { ListItem } from "../items";

interface Props {
  readonly item: ListItem;
  readonly children: ReactNode;
}

interface State {
  readonly item: ListItem;
  readonly failed: boolean;
}

/**
 * Keeps one row that cannot be drawn from closing the chat around it. The row
 * is tried again when its content changes.
 */
export class RowGuard extends Component<Props, State> {
  state: State = { item: this.props.item, failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps({ item }: Props, state: State) {
    return item === state.item ? null : { item, failed: false };
  }

  componentDidCatch(error: Error, { componentStack }: ErrorInfo) {
    console.error(`${error.stack ?? error.message}\n${componentStack ?? ""}`);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <AppText kind="footnote" tone="muted" style={{ paddingVertical: 8 }}>
        This part of the chat couldn’t be shown.
      </AppText>
    );
  }
}

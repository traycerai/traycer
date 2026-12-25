import { Component, type ErrorInfo, type ReactNode } from "react";
import { View } from "react-native";
import { common } from "../appearance";
import { EmptyState } from "./controls";

/** Keeps a failure while drawing `children` from closing the whole app. */
export class Guard extends Component<
  {
    /** What failed, mid-sentence: "This screen". */
    name: string;
    children: ReactNode;
  },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, { componentStack }: ErrorInfo) {
    console.error(`${error.stack ?? error.message}\n${componentStack ?? ""}`);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <View style={[common.fill, { justifyContent: "center" }]}>
        <EmptyState
          symbol="exclamationmark.triangle"
          title={`${this.props.name} hit an error`}
          detail={error.message}
          action={{
            label: "Try again",
            onPress: () => this.setState({ error: null }),
          }}
        />
      </View>
    );
  }
}

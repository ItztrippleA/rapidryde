import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Text } from "./Typography";

type Props = {
  children: ReactNode;
  fallback?: ReactNode;
  onReset?: () => void;
};

type State = { error: Error | null };

/** Keeps auth → home usable if a native map view throws. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn("[ErrorBoundary]", error.message, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }}>
        <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>Something went wrong on this screen.</Text>
        <Text style={{ fontSize: 13, opacity: 0.7, textAlign: "center" }}>{this.state.error.message}</Text>
        <Pressable
          onPress={() => {
            this.setState({ error: null });
            this.props.onReset?.();
          }}
          style={{ marginTop: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, backgroundColor: "#B8D92F" }}
        >
          <Text style={{ color: "#111", fontWeight: "700" }}>Try again</Text>
        </Pressable>
      </View>
    );
  }
}

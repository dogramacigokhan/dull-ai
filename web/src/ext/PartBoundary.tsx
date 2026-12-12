import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  /** Whose part it is and where, for the log line: "hello: slot task.header". */
  what: string;
  /** Shown in the part's place once it threw; nothing by default. */
  fallback?: ReactNode;
  children: ReactNode;
}

/**
 * Around each part an extension registered (a slot's component, a row's renderer): a throw while it renders stays
 * here instead of reaching the route's error page. The part's place then shows `fallback` (nothing by default) until
 * it mounts again, and the error is logged once.
 */
export class PartBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`Extension ${this.props.what} failed to render:`, error, info.componentStack);
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

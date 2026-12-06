import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Shown in the fallback so the user knows which part of the studio failed. */
  label?: string;
}

interface State {
  error: Error | null;
}

/**
 * Keeps a render error in one view from blanking the whole studio. The
 * fallback offers a local retry and a full window reload.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Velum Code UI error (${this.props.label ?? "app"})`, error, info.componentStack);
  }

  private retry = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "100%",
          padding: 24,
          background: "var(--bg, #18191b)",
          color: "var(--text, #e8eaed)",
          font: "14px/1.5 system-ui, sans-serif",
        }}
      >
        <div style={{ maxWidth: 560, width: "100%" }}>
          <h1 style={{ margin: "0 0 8px", fontSize: 18 }}>
            Something went wrong in {this.props.label ?? "the interface"}.
          </h1>
          <p style={{ margin: "0 0 16px", color: "var(--muted, #adb1b9)" }}>
            The rest of Velum Code is still running. Try again to rebuild this view, or reload the
            window if it keeps happening.
          </p>
          <pre
            style={{
              margin: "0 0 16px",
              padding: 12,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: "var(--panel, #242526)",
              border: "1px solid var(--border, #36383b)",
              borderRadius: 6,
              color: "var(--danger, #ff9b99)",
              fontSize: 12,
            }}
          >
            {error.message || String(error)}
          </pre>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={this.retry}
              style={{
                padding: "7px 14px",
                border: "none",
                borderRadius: 6,
                background: "var(--blue, #3988f6)",
                color: "#fff",
                font: "inherit",
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: "7px 14px",
                borderRadius: 6,
                background: "transparent",
                border: "1px solid var(--control-border, #454b55)",
                color: "var(--text, #e8eaed)",
                font: "inherit",
                cursor: "pointer",
              }}
            >
              Reload window
            </button>
          </div>
        </div>
      </div>
    );
  }
}

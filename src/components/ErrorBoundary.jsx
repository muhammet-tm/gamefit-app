import React from 'react';

/**
 * Catches a render error below it and shows `fallback` instead of letting
 * React unmount the whole app (which leaves a blank page).
 *
 * `fallback` is an element, or a function given the error and a `reset`
 * callback. `resetKey`: when it changes, the boundary tries its children
 * again, so a new coach answer gets a fresh chance after a broken one.
 *
 * Two are in use: one around every coach answer (CoachMarkdown), because an
 * answer is model output and a malformed chart block in it threw in render
 * (code audit of 29 November 2026, m8); and one at the app root, with a plain
 * recovery message, for anything else.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, resetKey: props.resetKey };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    if (props.resetKey !== state.resetKey) return { error: null, resetKey: props.resetKey };
    return null;
  }

  componentDidCatch(error) {
    // The error class and message only; never the props, which can hold user text.
    this.props.onError?.(error);
  }

  reset() {
    this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === 'function' ? fallback({ error, reset: this.reset }) : (fallback ?? null);
  }
}

/** The app root's fallback: a plain sentence and a way out, styled without any component that might itself be broken. */
export function AppCrashFallback() {
  return (
    <main
      role="alert"
      style={{
        minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        gap: 16, padding: 24, textAlign: 'center',
        backgroundColor: 'var(--gf-bg-primary, #141416)', color: 'var(--gf-text-primary, #F5F5F4)',
        fontFamily: 'Poppins, system-ui, sans-serif',
      }}
    >
      <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Something went wrong</h1>
      <p style={{ fontSize: 14, margin: 0, maxWidth: 320, color: 'var(--gf-text-secondary, #A1A1AA)' }}>
        This screen stopped working. Your workouts and rewards are saved on the server. Reload to continue.
      </p>
      <div style={{ display: 'flex', gap: 12 }}>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            padding: '12px 20px', borderRadius: 12, border: 'none', fontWeight: 700, fontSize: 14,
            backgroundColor: '#C8470E', color: '#FFFFFF', cursor: 'pointer',
          }}
        >
          Reload
        </button>
        <a
          href="/"
          style={{
            padding: '12px 20px', borderRadius: 12, fontWeight: 700, fontSize: 14, textDecoration: 'none',
            border: '1px solid var(--gf-border, #3F3F46)', color: 'var(--gf-text-primary, #F5F5F4)',
          }}
        >
          Go to start
        </a>
      </div>
    </main>
  );
}

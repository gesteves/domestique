import { Component, StrictMode, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Notice, ViewRoot } from './ui.js';

/**
 * Catches a view's rendering errors, so a result the view can't draw shows a
 * notice in the conversation instead of an empty frame. "Try again" renders
 * the view afresh.
 */
export class ViewErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <ViewRoot mode="inline">
        <Notice tone="error" onRetry={() => this.setState({ failed: false })}>
          This view couldn’t be shown. The answer in the conversation still has the details.
        </Notice>
      </ViewRoot>
    );
  }
}

/**
 * Render a view into the page's #root. Does nothing outside a browser, so a
 * test can import a view's module for its components.
 */
export function mountView(View: ComponentType): void {
  if (typeof document === 'undefined') return;
  const root = document.getElementById('root');
  if (!root) return;
  createRoot(root).render(
    <StrictMode>
      <ViewErrorBoundary>
        <View />
      </ViewErrorBoundary>
    </StrictMode>
  );
}

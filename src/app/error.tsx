'use client';

import { Button, Nav, PageHeading } from '../components/ui.js';

/**
 * What a page shows when rendering it or one of its actions fails, instead
 * of Next.js's bare error screen. The layout (footer, toaster) stays.
 */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <>
      <Nav />
      <main className="max-w-prose">
        <PageHeading title="Something went wrong">
          <p>Domestique couldn't finish that. Try again, or reload the page. If you were signed out, sign in again.</p>
        </PageHeading>
        <div className="flex flex-wrap gap-3">
          <Button variant="brand" icon="rotate" onClick={() => reset()}>
            Try again
          </Button>
          <Button href="/login">Sign in</Button>
        </div>
      </main>
    </>
  );
}

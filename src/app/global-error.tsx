'use client';

/**
 * The last resort, when the root layout itself fails: it replaces the
 * layout, so it brings its own `<html>` and plain styles.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: '36rem', margin: '4rem auto', padding: '0 1.25rem', lineHeight: 1.5 }}>
        <h1 style={{ fontSize: '1.75rem' }}>Something went wrong</h1>
        <p>Domestique couldn't load this page. Try again in a moment.</p>
        <button type="button" onClick={() => reset()} style={{ font: 'inherit', padding: '0.5rem 1rem', cursor: 'pointer' }}>
          Try again
        </button>
      </body>
    </html>
  );
}

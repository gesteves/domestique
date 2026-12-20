import type { Metadata } from 'next';
import { Button, Nav, PageHeading } from '../components/ui.js';

export const metadata: Metadata = { title: 'Page not found' };

/**
 * What an unknown URL shows, inside the site's layout, instead of Next.js's
 * bare 404 screen. Also shown by notFound(), e.g. for the web pages in
 * single-user mode, which has none.
 */
export default function NotFound() {
  return (
    <>
      <Nav />
      <main className="max-w-prose">
        <PageHeading title="Page not found">
          <p>There's nothing at this address. Check the link, or go back to the home page.</p>
        </PageHeading>
        <div className="flex flex-wrap gap-3">
          <Button variant="brand" href="/">
            Go to the home page
          </Button>
        </div>
      </main>
    </>
  );
}

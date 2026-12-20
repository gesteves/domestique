import { param, type SearchParams } from '../../web/urls.js';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { ConsentButtons } from '../../components/consent-buttons.js';
import { Nav, PageHeading } from '../../components/ui.js';
import { oauthClientName, redirectHost } from '../../web/oauth-client.js';
import { currentViewer, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Allow access' };

/**
 * The OAuth server's `consentPage`: asks a signed-in athlete whether an MCP
 * connector (Claude, ChatGPT, …) may use Domestique on their behalf.
 */
export default async function ConsentPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const web = webServices();
  if (!web) notFound();
  const params = await searchParams;
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');

  const clientName = (await oauthClientName(web, param(params.client_id))) ?? 'This app';
  const returnHost = redirectHost(param(params.redirect_uri));

  return (
    <>
      <Nav />
      <main className="max-w-prose">
        <PageHeading title={`Allow ${clientName} to use Domestique?`}>
          <p>
            {clientName} will be able to read your training data from the services you've connected, and change your
            Intervals.icu calendar, activities and wellness when you ask it to.
          </p>
        </PageHeading>
        <div className="space-y-2 leading-relaxed text-muted">
          <p>Only allow apps you set up yourself. You can disconnect it anytime in Settings.</p>
          {returnHost && <p>Afterwards, you'll go back to {returnHost}.</p>}
        </div>
        <ConsentButtons clientName={clientName === 'This app' ? 'the app' : clientName} />
      </main>
    </>
  );
}

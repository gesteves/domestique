import { headers } from 'next/headers.js';
import { notFound, redirect } from 'next/navigation.js';
import { Card, Nav } from '../../components/card.js';
import { ConsentButtons } from '../../components/consent-buttons.js';
import { currentViewer, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';

/**
 * The OAuth server's `consentPage`: asks a signed-in athlete whether an MCP
 * connector (Claude, ChatGPT, …) may use Domestique on their behalf.
 */
export default async function ConsentPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const web = webServices();
  if (!web) notFound();
  const params = await searchParams;
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');

  let clientName = 'An application';
  if (params.client_id) {
    try {
      const client = await web.auth.api.getOAuthClientPublic({
        query: { client_id: params.client_id },
        headers: await headers(),
      });
      clientName = client.client_name || client.client_id;
    } catch {
      // Unknown client: the consent call itself will fail and say so.
    }
  }

  return (
    <>
      <Nav name={viewer.name} isOwner={viewer.principal.isOwner} />
      <Card title="Connect to Domestique">
        <p className="mb-4 leading-relaxed">
          <strong>{clientName}</strong> wants to use Domestique as <strong>{viewer.name}</strong>. It will be able
          to read your training data from the services you've connected, and change your Intervals.icu
          calendar, activities and wellness when you ask it to.
        </p>
        <p className="text-sm text-gray-500">Only allow apps you're setting up yourself.</p>
        <ConsentButtons />
      </Card>
    </>
  );
}

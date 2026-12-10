import { notFound, redirect } from 'next/navigation.js';
import { Card, Nav } from '../../components/card.js';
import { SignOutButton } from '../../components/sign-out-button.js';
import { currentViewer, webServices } from '../../web/session.js';
import { mcpConnectorUrl } from '../../web/urls.js';

export const dynamic = 'force-dynamic';

/** The signed-in athlete's connections and how to add Domestique to an AI assistant. */
export default async function SettingsPage() {
  if (!webServices()) notFound();
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');

  return (
    <>
      <Nav name={viewer.name} isOwner={viewer.principal.isOwner} />
      <Card title="Settings">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">Intervals.icu</h2>
        <p className="mb-6">
          Signed in as <strong>{viewer.name}</strong> (athlete {viewer.principal.athleteId}).
        </p>

        <h2 className="mb-2 text-lg font-semibold text-gray-900">Add Domestique to your AI assistant</h2>
        <p className="mb-2 leading-relaxed">
          In Claude or ChatGPT, add a custom connector with this URL. You'll be asked to sign in and allow access.
        </p>
        <code className="mb-6 block break-all rounded-md bg-gray-100 p-3 text-sm">{mcpConnectorUrl()}</code>

        <SignOutButton />
      </Card>
    </>
  );
}

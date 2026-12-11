import { notFound, redirect } from 'next/navigation.js';
import { Card, Nav } from '../../components/card.js';
import { InviteForm } from '../../components/invite-form.js';
import { withdrawInvite } from '../../web/admin-actions.js';
import { currentViewer, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';

/** Owner only: invite athletes and see who has signed in. */
export default async function AdminPage() {
  const web = webServices();
  if (!web) notFound();
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');
  if (!viewer.principal.isOwner) notFound();

  const [invites, members] = await Promise.all([web.directory.listInvites(), web.directory.listMembers()]);

  return (
    <>
      <Nav name={viewer.name} isOwner />
      <Card title="Invites">
        <p className="mb-4 text-sm text-gray-600">
          Invited athletes can sign in with Intervals.icu. Their athlete ID is in their Intervals.icu settings.
          Withdrawing an invite signs them out and stops their connectors at once.
        </p>
        <InviteForm />
        {invites.length === 0 ? (
          <p className="text-sm text-gray-500">No invites yet.</p>
        ) : (
          <ul className="divide-y divide-gray-200">
            {invites.map((invite) => (
              <li key={invite.athleteId} className="flex items-center justify-between py-2">
                <span>
                  <span className="font-mono">{invite.athleteId}</span>
                  {invite.note && <span className="ml-2 text-gray-600">{invite.note}</span>}
                  {invite.joined && <span className="ml-2 text-xs text-green-700">signed in</span>}
                </span>
                <form action={withdrawInvite}>
                  <input type="hidden" name="athleteId" value={invite.athleteId} />
                  <button type="submit" className="text-sm text-red-700 underline hover:text-red-900">
                    Withdraw
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Athletes">
        <ul className="divide-y divide-gray-200">
          {members.map((member) => (
            <li key={member.userId} className="flex justify-between py-2">
              <span>
                {member.name} <span className="font-mono text-sm text-gray-500">{member.athleteId}</span>
                {member.isOwner && <span className="ml-2 text-xs text-gray-500">owner</span>}
              </span>
              <span className="text-sm text-gray-500">{member.joinedAt.toISOString().slice(0, 10)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

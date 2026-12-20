import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { ConfirmButton } from '../../components/confirm-button.js';
import { InviteForm } from '../../components/invite-form.js';
import { LocalDate } from '../../components/local-date.js';
import { Button, Nav, PageHeading, Section, ServiceList } from '../../components/ui.js';
import { deleteAthleteData, reinviteAthlete, withdrawInvite } from '../../web/admin-actions.js';
import { buildRoster, type RosterEntry } from '../../web/roster.js';
import { currentViewer, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Athletes' };

function RosterStatusText({ entry }: { entry: RosterEntry }) {
  const since = <LocalDate iso={entry.since.toISOString()} />;
  switch (entry.status) {
    case 'owner':
      return <>Owner</>;
    case 'joined':
      return <>Joined {since}</>;
    case 'invited':
      return <>Invited {since}, hasn't signed in yet</>;
    case 'no_access':
      return <span className="text-warn">No access: invite removed</span>;
  }
}

function RosterRow({ entry }: { entry: RosterEntry }) {
  const name = entry.name ?? entry.athleteId;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6">
      <div className="min-w-0">
        <p className="font-bold">
          {name}
          {entry.name && <span className="ml-2 font-normal text-muted tabular-nums">{entry.athleteId}</span>}
        </p>
        {entry.note && <p className="text-[0.9375rem] text-muted">{entry.note}</p>}
        <p className="text-sm text-muted">
          <RosterStatusText entry={entry} />
        </p>
      </div>
      {(entry.status === 'joined' || entry.status === 'invited') && (
        <ConfirmButton
          action={withdrawInvite}
          fields={{ athleteId: entry.athleteId }}
          label="Remove"
          appearance="plain"
          confirmLabel="Remove athlete"
          done={`${name} removed.`}
          question={`Remove ${name}?`}
          detail={
            entry.status === 'joined'
              ? 'This signs them out and cuts off their connected apps right away. Their settings are kept in case you invite them again, and you can delete them afterwards.'
              : "They won't be able to sign in."
          }
        />
      )}
      {entry.status === 'no_access' && (
        <div className="flex flex-wrap items-center gap-2">
          <ConfirmButton
            action={deleteAthleteData}
            fields={{ athleteId: entry.athleteId }}
            label="Delete data"
            appearance="plain"
            confirmLabel="Delete data"
            done={`${name}'s data deleted.`}
            question={`Delete ${name}'s data?`}
            detail="This deletes their settings and tasks, and disconnects their Whoop, Stride, Claude and ChatGPT. Their Intervals.icu data isn't touched. This can't be undone; if you invite them again, they start over."
          />
          <form action={reinviteAthlete}>
            <input type="hidden" name="athleteId" value={entry.athleteId} />
            <Button type="submit" icon="user-plus">
              Invite again
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}

/** Owner only: invite athletes and see who has access. */
export default async function AdminPage() {
  const web = webServices();
  if (!web) notFound();
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');
  if (!viewer.principal.isOwner) notFound();

  const [invites, members] = await Promise.all([web.directory.listInvites(), web.directory.listMembers()]);
  const roster = buildRoster(members, invites);

  return (
    <>
      <Nav current="admin" signedIn isOwner />
      <main>
        <PageHeading title="Athletes">
          <p>Invited athletes sign in with Intervals.icu and connect their own services.</p>
        </PageHeading>

        <Section id="invite" title="Invite an athlete">
          <InviteForm />
        </Section>

        <Section id="roster" title="Roster">
          <ServiceList>
            {roster.map((entry) => (
              <RosterRow key={entry.athleteId} entry={entry} />
            ))}
          </ServiceList>
        </Section>
      </main>
    </>
  );
}

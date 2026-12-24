import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { ActionButton, ConfirmButton } from '../../components/confirm-button.js';
import { InviteForm } from '../../components/invite-form.js';
import { LocalDate } from '../../components/local-date.js';
import { Actions, PageHeading, Row, RowList, Section } from '../../components/ui.js';
import { deleteAthleteData, reinviteAthlete, withdrawInvite } from '../../web/admin-actions.js';
import { buildRoster, type RosterEntry } from '../../web/roster.js';
import { currentViewer, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Athletes' };

/** When they joined or were invited, or why they can't sign in. */
function RosterDetail({ entry }: { entry: RosterEntry }) {
  const since = <LocalDate iso={entry.since.toISOString()} />;
  switch (entry.status) {
    case 'owner':
    case 'joined':
      return <>Joined {since}.</>;
    case 'invited':
      return <>Invited {since}. They haven't signed in yet.</>;
    case 'no_access':
      return <>Their invite was removed, so they can't sign in.</>;
  }
}

function RosterRow({ entry }: { entry: RosterEntry }) {
  const name = entry.name ?? entry.athleteId;
  return (
    <Row id={`athlete-${entry.athleteId}`} name={name} status={entry.status}>
      <p className="text-muted">
        {entry.name && <span className="tabular-nums">Athlete {entry.athleteId}. </span>}
        <RosterDetail entry={entry} />
      </p>
      {entry.note && <p>{entry.note}</p>}
      {(entry.status === 'joined' || entry.status === 'invited') && (
        <Actions>
          <ConfirmButton
            action={withdrawInvite}
            fields={{ athleteId: entry.athleteId }}
            label="Remove"
            icon="user-minus"
            confirmLabel="Remove athlete"
            done={`${name} removed.`}
            failure={`Couldn't remove ${name}. Try again, or reload the page.`}
            question={`Remove ${name}?`}
            detail={
              entry.status === 'joined'
                ? 'This signs them out and disconnects their apps right away. Their settings are kept in case you invite them again, and you can delete them afterwards.'
                : "They won't be able to sign in."
            }
          />
        </Actions>
      )}
      {entry.status === 'no_access' && (
        <Actions>
          <ActionButton
            action={reinviteAthlete}
            fields={{ athleteId: entry.athleteId }}
            label="Invite again"
            icon="user-plus"
            done={`${name} invited.`}
            failure={`Couldn't invite ${name}. Try again, or reload the page.`}
          />
          <ConfirmButton
            action={deleteAthleteData}
            fields={{ athleteId: entry.athleteId }}
            label="Delete data"
            icon="trash-can"
            done={`${name}'s data deleted.`}
            failure={`Couldn't delete ${name}'s data. Try again, or reload the page.`}
            question={`Delete ${name}'s data?`}
            detail="This deletes their settings and tasks, and disconnects their Whoop and their apps. Their Intervals.icu data isn't touched. This can't be undone."
          />
        </Actions>
      )}
    </Row>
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
    <main>
      <PageHeading title="Athletes">
        <p>Invited athletes sign in with Intervals.icu and connect their own services.</p>
      </PageHeading>

      <Section id="invite" title="Invite an athlete">
        <InviteForm />
      </Section>

      <Section id="roster" title="All athletes">
        <RowList>
          {roster.map((entry) => (
            <RosterRow key={entry.athleteId} entry={entry} />
          ))}
        </RowList>
      </Section>
    </main>
  );
}

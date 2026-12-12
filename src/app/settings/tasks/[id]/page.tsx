import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { RoutineForm } from '../../../../components/routine-forms.js';
import { TimezoneNote } from '../../../../components/timezone-note.js';
import { readIntervalsProfile } from '../../../../web/intervals-check.js';
import { routineFormValues } from '../../../../components/routine-list.js';
import { Nav, Notice, PageHeading } from '../../../../components/ui.js';
import { currentViewer, webServices } from '../../../../web/session.js';
import { taskAvailability } from '../../../../web/task-availability.js';
import { routineSettingsPath } from '../../../../web/urls.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Edit task' };

/** Routine IDs are UUIDs; anything else is no task of anyone's. */
const ROUTINE_ID = /^[0-9a-f-]{32,36}$/i;

/**
 * One task's page: the link Claude gives the athlete after adding a task
 * through an MCP tool, since tools never see a trigger URL or token. The
 * athlete pastes them here; it also edits any task. Signed out, sign-in
 * comes back here.
 */
export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const web = webServices();
  if (!web) notFound();
  const { id } = await params;
  const viewer = await currentViewer();
  if (!viewer) redirect(`/login?next=${encodeURIComponent(routineSettingsPath(id))}`);
  if (!ROUTINE_ID.test(id)) notFound();

  const [routine, whoopConnectedAt] = await Promise.all([
    web.routines.get(viewer.userId, id),
    web.settings.whoopConnectedAt(viewer.userId),
  ]);
  if (!routine) notFound();
  const whoopLinked = whoopConnectedAt !== null;

  return (
    <>
      <Nav current="settings" signedIn isOwner={viewer.principal.isOwner} />
      <main className="max-w-prose">
        <PageHeading title={routine.name}>
          <p>
            <a className="underline" href="/settings#tasks">
              Back to settings
            </a>
          </p>
        </PageHeading>
        {(routine.needsSetup || routine.tokenUnreadable) && (
          <div className="mb-6">
            <Notice tone="warn">
              {routine.needsSetup
                ? "Paste the trigger URL and token from the task's API trigger in Claude Code to finish setting it up. Until then, it won't run."
                : "Domestique can't read this task's saved token, so it won't run. Paste the token again."}
            </Notice>
          </div>
        )}
        <RoutineForm
          routine={routineFormValues(routine)}
          unavailable={taskAvailability(web, whoopLinked)}
          whoopLinked={whoopLinked}
          timezoneNote={<TimezoneNote profile={readIntervalsProfile(web.directory, viewer.principal.athleteId)} />}
          returnTo="/settings#tasks"
        />
      </main>
    </>
  );
}

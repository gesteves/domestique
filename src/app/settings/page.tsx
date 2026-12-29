import { Suspense, type ComponentProps } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { getConfig } from '../../auth/middleware.js';
import { ConfirmButton, FormDialog } from '../../components/confirm-button.js';
import { CopyField } from '../../components/copy-field.js';
import { LocalDate } from '../../components/local-date.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { AddFieldsForm, GarminForm, TrainerRoadForm, TrainerRoadSettingsForm } from '../../components/settings-forms.js';
import { RoutineList } from '../../components/routine-list.js';
import { Actions, Button, Notice, PageHeading, Row, RowList, Section } from '../../components/ui.js';
import { FlashToast } from '../../components/wa.js';
import { redisScope, type UserDirectory } from '../../users/directory.js';
import type { ConnectedApp } from '../../users/connected-apps.js';
import { lastRoutineRuns } from '../../webhooks/routine-last-run.js';
import { currentViewer, webServices, type Viewer } from '../../web/session.js';
import {
  addLocationField,
  addWhoopFields,
  disconnectApp,
  disconnectWhoop,
  removeGarminApiKey,
  removeTrainerRoadCalendar,
} from '../../web/settings-actions.js';
import { readIntervalsProfile, type IntervalsProfile } from '../../web/intervals-check.js';
import { TimezoneNote } from '../../components/timezone-note.js';
import { checkTrainerRoad, LOOKAHEAD_DAYS } from '../../web/trainerroad-check.js';
import { checkGarmin, GARMIN_LOOKBACK_DAYS } from '../../web/garmin-check.js';
import { missingFields } from '../../web/custom-fields.js';
import { LOCATION_FIELDS } from '../../webhooks/location-field.js';
import { WHOOP_FIELDS } from '../../webhooks/whoop-fields.js';
import { mcpConnectorUrl, messageFor, type SearchParams } from '../../web/urls.js';
import { TRAINERROAD_SPORTS, type TrainerRoadSport } from '../../utils/trainerroad-sports.js';
import { taskAvailability } from '../../web/task-availability.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

/** Messages for `?whoop=` after connecting Whoop. */
const WHOOP_MESSAGES: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Whoop connected.', ok: true },
  denied: { text: "You didn't allow access in Whoop, so it isn't connected.", ok: false },
  in_use: {
    text: 'That Whoop account is already connected to another athlete here. Sign in to Whoop with your own account, then connect again.',
    ok: false,
  },
  error: { text: "Couldn't connect Whoop. Try again.", ok: false },
  fields_added: { text: 'Added the missing fields to Intervals.icu.', ok: true },
};

/** Messages for `?intervals=` after adding the location field. */
const INTERVALS_MESSAGES: Record<string, string> = {
  field_added: 'Added the Location field to Intervals.icu.',
};

function ConnectedApps({ apps }: { apps: ConnectedApp[] }) {
  if (apps.length === 0) return <p className="text-muted">No apps connected yet. They show up here once you connect one.</p>;
  return (
    <RowList>
      {apps.map((app) => (
        <Row key={app.clientId} id={`app-${app.clientId}`} name={app.name} status="connected">
          <p className="text-muted">
            Since <LocalDate iso={app.connectedAt.toISOString()} />.
          </p>
          <Actions>
            <ConfirmButton
              action={disconnectApp}
              fields={{ clientId: app.clientId }}
              label="Disconnect"
              icon="plug-circle-xmark"
              question={`Disconnect ${app.name}?`}
              done={`${app.name} disconnected.`}
              failure={`Couldn't disconnect ${app.name}. Try again, or reload the page.`}
              detail={`${app.name} can't use Domestique after this. To use it again, add the connector again.`}
            />
          </Actions>
        </Row>
      ))}
    </RowList>
  );
}

function SignedInAs({ viewer }: { viewer: Viewer }) {
  return (
    <p>
      Signed in as <strong>{viewer.name}</strong>, athlete <span className="tabular-nums">{viewer.principal.athleteId}</span>.
    </p>
  );
}

/** Whether new activities get their location, and a button to add the field it goes into. */
async function LocationField({ directory, athleteId }: { directory: UserDirectory; athleteId: string }) {
  const missing = await missingFields(directory, athleteId, LOCATION_FIELDS);
  if (missing === null) return <p className="text-muted">Couldn't check your Location field. Reload the page to check again.</p>;
  if (missing.length === 0) {
    return <p className="text-muted">Saves where each new outdoor activity or Rouvy ride started in your Location field.</p>;
  }
  return (
    <>
      <p>
        To see where your activities took place, add the <span className="font-semibold">Location</span> custom field to
        Intervals.icu. Domestique fills it in for new outdoor activities and Rouvy rides.
      </p>
      <AddFieldsForm count={1} action={addLocationField} />
    </>
  );
}

interface IntervalsProps {
  viewer: Viewer;
  profile: Promise<IntervalsProfile>;
  /** Set when this server can look up where activities took place. */
  locations: UserDirectory | null;
  message?: string;
}

/** Intervals.icu, once Domestique's access has been checked. */
async function IntervalsRow({ viewer, profile, locations, message }: IntervalsProps) {
  const { check } = await profile;
  if (check === 'revoked') {
    return (
      <Row id="svc-intervals" name="Intervals.icu" status="broken">
        <SignedInAs viewer={viewer} />
        <p>
          Domestique can't read your Intervals.icu data anymore. Reconnect to allow it again.
        </p>
        <Actions>
          <SignInButton label="Reconnect Intervals.icu" large={false} />
        </Actions>
      </Row>
    );
  }
  return (
    <Row id="svc-intervals" name="Intervals.icu" status={check === 'unreachable' ? 'unchecked' : 'connected'}>
      <SignedInAs viewer={viewer} />
      {message && <FlashToast message={message} param="intervals" />}
      {check === 'unreachable' && <p>Couldn't reach Intervals.icu. Reload the page to check again.</p>}
      {check === 'ok' && locations && (
        <Suspense fallback={<p className="text-muted">Checking your Location field…</p>}>
          <LocationField directory={locations} athleteId={viewer.principal.athleteId} />
        </Suspense>
      )}
    </Row>
  );
}

function Intervals(props: IntervalsProps) {
  return (
    <Suspense
      fallback={
        <Row id="svc-intervals" name="Intervals.icu" status="checking">
          <SignedInAs viewer={props.viewer} />
        </Row>
      }
    >
      <IntervalsRow {...props} />
    </Suspense>
  );
}

/** The Intervals.icu custom fields Whoop data goes into. */
function WhoopFieldList() {
  return (
    <wa-details suppressHydrationWarning summary="Which fields are filled in" appearance="plain" className="text-[0.9375rem]">
      <div className="space-y-3">
        <p className="text-muted">
          Whoop data goes into these custom fields. In Intervals.icu, they're in Settings, under Custom Fields.
        </p>
        <ul className="divide-y divide-line text-sm">
          {WHOOP_FIELDS.map((f) => (
            <li key={f.code} className="flex flex-wrap justify-between gap-x-4 py-1.5">
              <span className="font-semibold select-all">{f.code}</span>
              <span className="text-muted">
                {f.holds}, {f.kind} field
              </span>
            </li>
          ))}
        </ul>
      </div>
    </wa-details>
  );
}

/** Which Whoop fields the athlete has in Intervals.icu, and a button to add the rest. */
async function WhoopFields({ directory, athleteId }: { directory: UserDirectory; athleteId: string }) {
  const missing = await missingFields(directory, athleteId, WHOOP_FIELDS);
  const total = WHOOP_FIELDS.length;
  return (
    <>
      {missing === null ? (
        <p className="text-muted">Couldn't check your Intervals.icu fields. Reload the page to check again.</p>
      ) : missing.length === 0 ? (
        <p>All {total} Intervals.icu fields are set up.</p>
      ) : (
        <>
          <p>
            To copy all your Whoop data, add {missing.length === 1 ? 'this custom field' : 'these custom fields'} to
            Intervals.icu:{' '}
            {missing.map((f, i) => (
              <span key={f.code}>
                {i > 0 && ', '}
                <span className="font-semibold">{f.code}</span>
              </span>
            ))}
            .
          </p>
          <AddFieldsForm count={missing.length} action={addWhoopFields} />
        </>
      )}
      <WhoopFieldList />
    </>
  );
}

function WhoopRow({
  available,
  connectedAt,
  message,
  directory,
  athleteId,
}: {
  available: boolean;
  connectedAt: Date | null;
  message?: { text: string; ok: boolean };
  directory: UserDirectory;
  athleteId: string;
}) {
  if (!available) {
    return (
      <Row id="svc-whoop" name="Whoop" status="unavailable">
        <p className="text-muted">Whoop isn't set up on this server.</p>
      </Row>
    );
  }
  return (
    <Row id="svc-whoop" name="Whoop" status={connectedAt ? 'connected' : 'off'}>
      {message &&
        (message.ok ? <FlashToast message={message.text} param="whoop" /> : <Notice tone="error">{message.text}</Notice>)}
      {connectedAt ? (
        <p>
          Copying your strain, sleep and recovery into Intervals.icu since{' '}
          <LocalDate iso={connectedAt.toISOString()} />.
        </p>
      ) : (
        <p className="text-muted">Adds your recovery, sleep, HRV and strain, and copies them into your Intervals.icu custom fields.</p>
      )}
      {connectedAt && (
        <Suspense fallback={<p className="text-muted">Checking your Intervals.icu fields…</p>}>
          <WhoopFields directory={directory} athleteId={athleteId} />
        </Suspense>
      )}
      <Actions>
        {connectedAt ? (
          <>
            <Button href="/api/connect/whoop/start" icon="rotate">
              Reconnect
            </Button>
            <ConfirmButton
              action={disconnectWhoop}
              label="Disconnect"
              icon="plug-circle-xmark"
              question="Disconnect Whoop?"
              done="Whoop disconnected."
              failure="Couldn't disconnect Whoop. Try again, or reload the page."
              detail="Domestique stops reading your Whoop data and copying it into Intervals.icu. What's already copied stays."
            />
          </>
        ) : (
          <Button href="/api/connect/whoop/start" variant="brand" icon="plug">
            Connect Whoop
          </Button>
        )}
      </Actions>
    </Row>
  );
}

const PLANNED: Record<TrainerRoadSport, string> = { cycling: 'rides', running: 'runs', swimming: 'swims' };

/** Which TrainerRoad workouts are synced. */
function SyncedSports({ sports }: { sports: TrainerRoadSport[] | null }) {
  const names = (sports ?? TRAINERROAD_SPORTS).map((s) => PLANNED[s]);
  const last = names.pop();
  return <p className="text-muted">Syncing {names.length > 0 ? `${names.join(', ')} and ${last}` : last}.</p>;
}

interface TrainerRoadProps {
  calendarUrl: string;
  sports: TrainerRoadSport[] | null;
  scope: string | undefined;
}

/** TrainerRoad, once its calendar has been read. */
async function TrainerRoadRow({ calendarUrl, sports, scope }: TrainerRoadProps) {
  const check = await checkTrainerRoad(calendarUrl, scope, sports);
  return (
    <Row id="svc-trainerroad" name="TrainerRoad" status={check.ok ? 'connected' : check.problem === 'rejected' ? 'broken' : 'unchecked'}>
      {!check.ok ? (
        check.problem === 'rejected' ? (
          <p>
            Domestique can't read your calendar with this link. Copy the link again from the Connections page in
            TrainerRoad, then paste it under Edit.
          </p>
        ) : (
          <p>Couldn't reach TrainerRoad. Reload the page to check again.</p>
        )
      ) : check.next ? (
        <p>
          Next workout: <strong>{check.next.name}</strong>,{' '}
          <LocalDate iso={check.next.scheduledFor} weekday allDay={check.next.allDay} />.
        </p>
      ) : (
        <p>No workouts in the next {LOOKAHEAD_DAYS} days.</p>
      )}
      <SyncedSports sports={sports} />
      <TrainerRoadActions sports={sports} broken={!check.ok && check.problem === 'rejected'} />
    </Row>
  );
}

function TrainerRoadActions({ sports, broken }: { sports: TrainerRoadSport[] | null; broken?: boolean }) {
  return (
    <Actions>
      {/* A link that stopped working is replaced in here, so it's the button to press. */}
      <FormDialog trigger={{ label: 'Edit', icon: 'pen', variant: broken ? 'brand' : 'neutral' }} label="Edit TrainerRoad">
        <TrainerRoadSettingsForm sports={sports} />
      </FormDialog>
      <ConfirmButton
        action={removeTrainerRoadCalendar}
        label="Disconnect"
        icon="plug-circle-xmark"
        question="Disconnect TrainerRoad?"
        done="TrainerRoad disconnected."
        failure="Couldn't disconnect TrainerRoad. Try again, or reload the page."
        detail="Domestique stops reading your planned workouts, training phases and races."
      />
    </Actions>
  );
}

function TrainerRoad({ calendarUrl, sports, scope }: Omit<TrainerRoadProps, 'calendarUrl'> & { calendarUrl: string | null }) {
  if (!calendarUrl) {
    return (
      <Row id="svc-trainerroad" name="TrainerRoad" status="off">
        <p className="text-muted">Adds your planned workouts, training phases and races.</p>
        <Actions>
          <FormDialog trigger={{ label: 'Connect TrainerRoad', icon: 'plug', variant: 'brand' }} label="Connect TrainerRoad">
            <TrainerRoadForm />
          </FormDialog>
        </Actions>
      </Row>
    );
  }
  return (
    <Suspense
      fallback={
        <Row id="svc-trainerroad" name="TrainerRoad" status="checking">
          <p className="text-muted">Reading your calendar…</p>
          <SyncedSports sports={sports} />
          <TrainerRoadActions sports={sports} />
        </Row>
      }
    >
      <TrainerRoadRow calendarUrl={calendarUrl} sports={sports} scope={scope} />
    </Suspense>
  );
}

/** Garmin, once its activities have been read with the saved key. */
async function GarminRow({ apiKey, scope }: { apiKey: string; scope: string | undefined }) {
  const check = await checkGarmin(apiKey, scope);
  const rejected = !check.ok && check.problem === 'rejected';
  return (
    <Row id="svc-garmin" name="Garmin" status={check.ok ? 'connected' : rejected ? 'broken' : 'unchecked'}>
      {!check.ok ? (
        rejected ? (
          <p>
            Garmin doesn't accept your key. It may have expired or been deleted. Create a new one in Garmin Connect,
            then replace it here.
          </p>
        ) : (
          <p>Couldn't reach Garmin to check your key. Reload the page to check again.</p>
        )
      ) : check.latest ? (
        <p>
          Latest activity: <strong>{check.latest.name}</strong>, <LocalDate iso={check.latest.startTime} weekday />.
          {check.latest.trainingEffect?.aerobic != null && (
            <>
              {' '}
              Training Effect {check.latest.trainingEffect.aerobic.toFixed(1)}
              {check.latest.trainingEffect.label ? `, ${check.latest.trainingEffect.label}` : ''}.
            </>
          )}
        </p>
      ) : (
        <p>No activities in the past {GARMIN_LOOKBACK_DAYS} days.</p>
      )}
      <GarminActions rejected={rejected} />
    </Row>
  );
}

function GarminActions({ rejected }: { rejected?: boolean }) {
  return (
    <Actions>
      {/* A key Garmin stopped accepting is fixed by replacing it, so it's the button to press. */}
      <FormDialog trigger={{ label: 'Replace key', icon: 'key', variant: rejected ? 'brand' : 'neutral' }} label="Replace Garmin key">
        <GarminForm configured />
      </FormDialog>
      <ConfirmButton
        action={removeGarminApiKey}
        label="Disconnect"
        icon="plug-circle-xmark"
        question="Disconnect Garmin?"
        done="Garmin disconnected."
        failure="Couldn't disconnect Garmin. Try again, or reload the page."
        detail="Domestique deletes your key and stops reading your Garmin data. To revoke the key itself, delete it in Garmin Connect."
      />
    </Actions>
  );
}

function Garmin({ apiKey, scope }: { apiKey: string | null; scope: string | undefined }) {
  if (!apiKey) {
    return (
      <Row id="svc-garmin" name="Garmin" status="off">
        <p className="text-muted">
          Adds Training Effect to your workouts, and your running and cycling VO2max.
        </p>
        <Actions>
          <FormDialog trigger={{ label: 'Connect Garmin', icon: 'plug', variant: 'brand' }} label="Connect Garmin">
            <GarminForm configured={false} />
          </FormDialog>
        </Actions>
      </Row>
    );
  }
  return (
    <Suspense
      fallback={
        <Row id="svc-garmin" name="Garmin" status="checking">
          <p className="text-muted">Reading your Garmin activities…</p>
          <GarminActions />
        </Row>
      }
    >
      <GarminRow apiKey={apiKey} scope={scope} />
    </Suspense>
  );
}

/** The task list, once each task's last run has been read. */
async function Tasks({ runs, ...props }: Omit<ComponentProps<typeof RoutineList>, 'runs'> & { runs: ReturnType<typeof lastRoutineRuns> }) {
  return <RoutineList {...props} runs={await runs} />;
}

/** The signed-in athlete's connector URL, connected apps and services. */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const web = webServices();
  if (!web) notFound();
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');

  const config = getConfig();
  const { principal } = viewer;
  const scope = redisScope(principal);
  const [settings, whoopConnectedAt, apps, routines, params] = await Promise.all([
    web.settings.get(viewer.userId),
    web.settings.whoopConnectedAt(viewer.userId),
    web.apps.list(viewer.userId),
    web.routines.list(viewer.userId),
    searchParams,
  ]);
  // Read from Redis, which can be slow to answer while it reconnects: the
  // task list streams in after the rest of the page.
  const runs = lastRoutineRuns(routines.map((r) => r.id));
  const whoopMessage = messageFor(WHOOP_MESSAGES, params.whoop);
  const whoopLinked = whoopConnectedAt !== null;
  const unavailable = taskAvailability(web, whoopLinked);
  // One read of the profile: the Intervals.icu row checks access with it, and quiet hours show its timezone.
  const intervalsProfile = readIntervalsProfile(web.directory, principal.athleteId);

  return (
    <main>
      <PageHeading title="Settings" />

      <Section
        id="apps"
        title="Apps"
        description="Use Domestique in Claude or ChatGPT: add this URL as a custom connector, then sign in with Intervals.icu."
      >
        <div className="space-y-4">
          <CopyField label="Connector URL" value={mcpConnectorUrl()} copyLabel="Copy URL" />
          <ConnectedApps apps={apps} />
        </div>
      </Section>

      <Section id="services" title="Services">
        <RowList>
          <Intervals
            viewer={viewer}
            profile={intervalsProfile}
            locations={config.intervalsWebhookSecret && config.googleGeocoding ? web.directory : null}
            message={messageFor(INTERVALS_MESSAGES, params.intervals)}
          />
          <WhoopRow
            available={web.whoopConnect !== null}
            connectedAt={whoopConnectedAt}
            message={whoopMessage}
            directory={web.directory}
            athleteId={principal.athleteId}
          />
          <TrainerRoad calendarUrl={settings.trainerroadCalendarUrl} sports={settings.trainerroadSports} scope={scope} />
          <Garmin apiKey={settings.garminApiKey} scope={scope} />
        </RowList>
      </Section>

      <Section
        id="tasks"
        title="Tasks"
        description="Start a Claude Code task when you upload an activity, or when Whoop scores your recovery or sleep."
      >
        <Suspense fallback={<p className="text-muted">Loading your tasks…</p>}>
          <Tasks
            routines={routines}
            runs={runs}
            unavailable={unavailable}
            whoopLinked={whoopLinked}
            offered={config.intervalsWebhookSecret !== null || web.whoopConnect !== null}
            isOwner={principal.isOwner}
            timezoneNote={<TimezoneNote profile={intervalsProfile} />}
          />
        </Suspense>
      </Section>
    </main>
  );
}

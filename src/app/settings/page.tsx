import { Suspense, type ComponentProps, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { getConfig } from '../../auth/middleware.js';
import { ConfirmButton, FormDialog } from '../../components/confirm-button.js';
import { CopyField } from '../../components/copy-field.js';
import { LocalDate } from '../../components/local-date.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { AddWhoopFieldsForm, GarminForm, TrainerRoadForm } from '../../components/settings-forms.js';
import { RoutineList } from '../../components/routine-list.js';
import { Actions, Button, EmptyState, Nav, Notice, PageHeading, Section, ServiceList, ServiceRow } from '../../components/ui.js';
import { FlashToast } from '../../components/wa.js';
import { redisScope, type UserDirectory } from '../../users/directory.js';
import type { ConnectedApp } from '../../users/connected-apps.js';
import { lastRoutineRuns } from '../../webhooks/routine-last-run.js';
import { currentViewer, webServices, type Viewer } from '../../web/session.js';
import {
  disconnectApp,
  disconnectStride,
  disconnectWhoop,
  removeGarminApiKey,
  removeTrainerRoadCalendar,
} from '../../web/settings-actions.js';
import { readIntervalsProfile, type IntervalsProfile } from '../../web/intervals-check.js';
import { TimezoneNote } from '../../components/timezone-note.js';
import { checkTrainerRoad, LOOKAHEAD_DAYS } from '../../web/trainerroad-check.js';
import { checkGarmin, GARMIN_LOOKBACK_DAYS } from '../../web/garmin-check.js';
import { checkStride, STRIDE_LOOKAHEAD_DAYS } from '../../web/stride-check.js';
import { StrideClient } from '../../clients/stride.js';
import { missingWhoopFields } from '../../web/whoop-fields.js';
import { WHOOP_FIELDS } from '../../webhooks/whoop-fields.js';
import { mcpConnectorUrl, messageFor, type SearchParams } from '../../web/urls.js';
import { taskAvailability } from '../../web/task-availability.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

/** Messages for `?stride=` after connecting Stride. */
const STRIDE_MESSAGES: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Stride connected.', ok: true },
  denied: { text: "You didn't allow access in Stride, so it isn't connected.", ok: false },
  in_use: {
    text: 'That Stride account is already connected to another athlete here. Sign in to Stride with your own account, then connect again.',
    ok: false,
  },
  error: { text: "Couldn't connect Stride. Try again.", ok: false },
};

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


function ConnectedApps({ apps }: { apps: ConnectedApp[] }) {
  if (apps.length === 0) {
    return (
      <EmptyState icon="plug">No apps connected yet. Once you add the URL above in Claude or ChatGPT, it shows up here.</EmptyState>
    );
  }
  return (
    <ServiceList>
      {apps.map((app) => (
        <div key={app.clientId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6">
          <div>
            <p className="font-bold">{app.name}</p>
            <p className="text-sm text-muted">
              Connected <LocalDate iso={app.connectedAt.toISOString()} />
            </p>
          </div>
          <ConfirmButton
            action={disconnectApp}
            fields={{ clientId: app.clientId }}
            label="Disconnect"
            appearance="plain"
            question={`Disconnect ${app.name}?`}
            done={`${app.name} disconnected.`}
            detail={`${app.name} can't use Domestique after this, though access it already has lasts up to an hour. To use it again, add the connector again.`}
          />
        </div>
      ))}
    </ServiceList>
  );
}

function SignedInAs({ viewer }: { viewer: Viewer }) {
  return (
    <p>
      Signed in as <strong>{viewer.name}</strong>, athlete <span className="tabular-nums">{viewer.principal.athleteId}</span>.
    </p>
  );
}

/** Intervals.icu, once Domestique's access has been checked. */
async function IntervalsRow({ viewer, profile }: { viewer: Viewer; profile: Promise<IntervalsProfile> }) {
  const { check } = await profile;
  if (check === 'revoked') {
    return (
      <ServiceRow id="svc-intervals" name="Intervals.icu" status="attention">
        <SignedInAs viewer={viewer} />
        <p>
          Domestique can't read your Intervals.icu data anymore. If you removed its access in Intervals.icu, reconnect
          to allow it again.
        </p>
        <Actions>
          <SignInButton label="Reconnect Intervals.icu" large={false} />
        </Actions>
      </ServiceRow>
    );
  }
  return (
    <ServiceRow id="svc-intervals" name="Intervals.icu" status="connected">
      <SignedInAs viewer={viewer} />
      {check === 'unreachable' && <p className="text-muted">Couldn't reach Intervals.icu just now to check access.</p>}
    </ServiceRow>
  );
}

function Intervals({ viewer, profile }: { viewer: Viewer; profile: Promise<IntervalsProfile> }) {
  return (
    <Suspense
      fallback={
        <ServiceRow id="svc-intervals" name="Intervals.icu" status="checking">
          <SignedInAs viewer={viewer} />
        </ServiceRow>
      }
    >
      <IntervalsRow viewer={viewer} profile={profile} />
    </Suspense>
  );
}

/** The Intervals.icu custom fields Whoop data goes into. */
function WhoopFieldList() {
  return (
    <wa-details suppressHydrationWarning summary="Which Intervals.icu fields are filled in" appearance="plain" className="text-[0.9375rem]">
      <div className="space-y-3">
        <p className="text-muted">
          Whoop data goes into these Intervals.icu custom fields, under Settings, Custom Fields. Missing ones are
          skipped.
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
  const missing = await missingWhoopFields(directory, athleteId);
  const total = WHOOP_FIELDS.length;
  return (
    <>
      {missing === null ? (
        <p className="text-muted">Couldn't check your Intervals.icu fields just now.</p>
      ) : missing.length === 0 ? (
        <p>All {total} Intervals.icu fields are set up.</p>
      ) : (
        <>
          <p>
            {missing.length === total
              ? `None of the ${total} Intervals.icu fields are set up yet`
              : `${missing.length} of the ${total} Intervals.icu fields ${missing.length === 1 ? "isn't" : "aren't"} set up yet`}
            , so that data isn't copied:{' '}
            {missing.map((f, i) => (
              <span key={f.code}>
                {i > 0 && ', '}
                <span className="font-semibold">{f.code}</span>
              </span>
            ))}
            .
          </p>
          <AddWhoopFieldsForm count={missing.length} />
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
      <ServiceRow id="svc-whoop" name="Whoop" status="unavailable">
        <p className="text-muted">Whoop isn't set up on this server.</p>
      </ServiceRow>
    );
  }
  return (
    <ServiceRow id="svc-whoop" name="Whoop" status={connectedAt ? 'connected' : 'off'}>
      {message &&
        (message.ok ? <FlashToast message={message.text} param="whoop" /> : <Notice tone="error">{message.text}</Notice>)}
      {connectedAt ? (
        <p>
          Since <LocalDate iso={connectedAt.toISOString()} />, your strain, sleep and recovery are copied into
          Intervals.icu as they come in.
        </p>
      ) : (
        <p className="text-muted">Adds your recovery, sleep, HRV and strain, and copies them into Intervals.icu.</p>
      )}
      {connectedAt ? (
        <Suspense fallback={<p className="text-muted">Checking your Intervals.icu fields…</p>}>
          <WhoopFields directory={directory} athleteId={athleteId} />
        </Suspense>
      ) : (
        <WhoopFieldList />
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
              question="Disconnect Whoop?"
              done="Whoop disconnected."
              detail="Domestique stops reading your Whoop data and copying it into Intervals.icu. What's already copied stays."
            />
          </>
        ) : (
          <Button href="/api/connect/whoop/start" variant="brand" icon="plug">
            Connect Whoop
          </Button>
        )}
      </Actions>
    </ServiceRow>
  );
}

function StrideActions({ connected, broken }: { connected: boolean; broken?: boolean }) {
  return (
    <Actions>
      {connected ? (
        <>
          {/* Access Stride stopped accepting is fixed by connecting again, so it's the button to press. */}
          <Button href="/api/connect/stride/start" icon="rotate" variant={broken ? 'brand' : 'neutral'}>
            Reconnect
          </Button>
          <ConfirmButton
            action={disconnectStride}
            label="Disconnect"
            question="Disconnect Stride?"
            done="Stride disconnected."
            detail="Domestique stops reading your plan, races and calendar notes from Stride. To remove its access completely, also remove Domestique in Stride's settings."
          />
        </>
      ) : (
        <Button href="/api/connect/stride/start" variant="brand" icon="plug">
          Connect Stride
        </Button>
      )}
    </Actions>
  );
}

/** Stride, once its calendar has been read. */
async function StrideCheckedRow({ client, flash }: { client: StrideClient; flash: ReactNode }) {
  const check = await checkStride(client);
  return (
    <ServiceRow id="svc-stride" name="Stride" status={check.ok ? 'connected' : 'attention'}>
      {flash}
      {!check.ok ? (
        check.problem === 'reconnect' ? (
          <p>Domestique can't read your Stride data anymore. If you removed its access in Stride, connect again.</p>
        ) : check.problem === 'subscription' ? (
          <p>Your Stride subscription isn't active, so Stride doesn't share your data. It comes back when you subscribe again.</p>
        ) : (
          <p>Couldn't reach Stride just now. You're still connected.</p>
        )
      ) : check.next ? (
        <p>
          Next session: <strong>{check.next.name}</strong>, <LocalDate iso={check.next.plannedFor} weekday allDay />.
        </p>
      ) : (
        <p>Your calendar is connected. It has no planned sessions in the next {STRIDE_LOOKAHEAD_DAYS} days.</p>
      )}
      <StrideActions connected broken={!check.ok && check.problem === 'reconnect'} />
    </ServiceRow>
  );
}

function StrideRow({
  oauth,
  connected,
  scope,
  message,
}: {
  oauth: { clientId: string; clientSecret: string } | null;
  connected: boolean;
  scope: string | undefined;
  message?: { text: string; ok: boolean };
}) {
  const flash =
    message && (message.ok ? <FlashToast message={message.text} param="stride" /> : <Notice tone="error">{message.text}</Notice>);
  if (!oauth) {
    return (
      <ServiceRow id="svc-stride" name="Stride" status="unavailable">
        <p className="text-muted">Stride isn't set up on this server.</p>
      </ServiceRow>
    );
  }
  if (!connected) {
    return (
      <ServiceRow id="svc-stride" name="Stride" status="off">
        {flash}
        <p className="text-muted">Adds your planned sessions, races and calendar notes from Stride.</p>
        <StrideActions connected={false} />
      </ServiceRow>
    );
  }
  // The message waits for the check, so its toast shows once.
  return (
    <Suspense
      fallback={
        <ServiceRow id="svc-stride" name="Stride" status="checking">
          <p className="text-muted">Reading your Stride calendar…</p>
          <StrideActions connected />
        </ServiceRow>
      }
    >
      <StrideCheckedRow client={new StrideClient({ oauth, tokenScope: scope })} flash={flash} />
    </Suspense>
  );
}

/** TrainerRoad, once its calendar has been read. */
async function TrainerRoadRow({ calendarUrl, scope }: { calendarUrl: string; scope: string | undefined }) {
  const check = await checkTrainerRoad(calendarUrl, scope);
  return (
    <ServiceRow id="svc-trainerroad" name="TrainerRoad" status={check.ok ? 'connected' : 'attention'}>
      {!check.ok ? (
        <p>Couldn't read your calendar just now. If you reset your calendar link on TrainerRoad's Connections page, paste the new one.</p>
      ) : check.next ? (
        <p>
          Next workout: <strong>{check.next.name}</strong>,{' '}
          <LocalDate iso={check.next.scheduledFor} weekday allDay={check.next.allDay} />.
        </p>
      ) : (
        <p>Your calendar is connected. It has no workouts in the next {LOOKAHEAD_DAYS} days.</p>
      )}
      <TrainerRoadActions configured broken={!check.ok} />
    </ServiceRow>
  );
}

function TrainerRoadActions({ configured, broken }: { configured: boolean; broken?: boolean }) {
  return (
    <Actions>
      {/* A link that stopped working is fixed by replacing it, so it's the button to press. */}
      <FormDialog trigger={{ label: 'Replace link', icon: 'link', variant: broken ? 'brand' : 'neutral' }} label="Replace your TrainerRoad link">
        <TrainerRoadForm configured={configured} />
      </FormDialog>
      <ConfirmButton
        action={removeTrainerRoadCalendar}
        label="Disconnect"
        question="Disconnect TrainerRoad?"
        done="TrainerRoad disconnected."
        detail="Domestique stops reading your planned workouts, training phases and races from TrainerRoad."
      />
    </Actions>
  );
}

function TrainerRoad({ calendarUrl, scope }: { calendarUrl: string | null; scope: string | undefined }) {
  if (!calendarUrl) {
    return (
      <ServiceRow id="svc-trainerroad" name="TrainerRoad" status="off">
        <p className="text-muted">Adds your planned workouts, training phases and races.</p>
        <TrainerRoadForm configured={false} />
      </ServiceRow>
    );
  }
  return (
    <Suspense
      fallback={
        <ServiceRow id="svc-trainerroad" name="TrainerRoad" status="checking">
          <p className="text-muted">Reading your calendar…</p>
          <TrainerRoadActions configured />
        </ServiceRow>
      }
    >
      <TrainerRoadRow calendarUrl={calendarUrl} scope={scope} />
    </Suspense>
  );
}

/** Garmin, once its activities have been read with the saved key. */
async function GarminRow({ apiKey, scope }: { apiKey: string; scope: string | undefined }) {
  const check = await checkGarmin(apiKey, scope);
  const rejected = !check.ok && check.problem === 'rejected';
  return (
    <ServiceRow id="svc-garmin" name="Garmin" status={check.ok ? 'connected' : rejected ? 'invalid' : 'unverified'}>
      {!check.ok ? (
        rejected ? (
          <p>
            Garmin doesn't accept this key. It may have expired or been deleted, or it wasn't copied in full. Create a
            new one in Garmin Connect, then replace it here.
          </p>
        ) : (
          <p>Your key is saved, but Garmin Connect couldn't be reached to check it. Reload this page to check again.</p>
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
        <p>Your key works. Garmin has no activities from the past {GARMIN_LOOKBACK_DAYS} days.</p>
      )}
      <GarminActions rejected={rejected} />
    </ServiceRow>
  );
}

function GarminActions({ rejected }: { rejected?: boolean }) {
  return (
    <Actions>
      {/* A key Garmin stopped accepting is fixed by replacing it, so it's the button to press. */}
      <FormDialog trigger={{ label: 'Replace key', icon: 'key', variant: rejected ? 'brand' : 'neutral' }} label="Replace your Garmin API key">
        <GarminForm configured />
      </FormDialog>
      <ConfirmButton
        action={removeGarminApiKey}
        label="Disconnect"
        question="Disconnect Garmin?"
        done="Garmin disconnected."
        detail="Domestique deletes your API key and stops reading Training Effect and VO2max from Garmin. To revoke the key itself, delete it in Garmin Connect."
      />
    </Actions>
  );
}

function Garmin({ apiKey, scope }: { apiKey: string | null; scope: string | undefined }) {
  if (!apiKey) {
    return (
      <ServiceRow id="svc-garmin" name="Garmin" status="off">
        <p className="text-muted">
          Adds Garmin's Training Effect to your workouts, Zwift and other uploads included, and your running and
          cycling VO2max.
        </p>
        <GarminForm configured={false} />
      </ServiceRow>
    );
  }
  return (
    <Suspense
      fallback={
        <ServiceRow id="svc-garmin" name="Garmin" status="checking">
          <p className="text-muted">Reading your Garmin activities…</p>
          <GarminActions />
        </ServiceRow>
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
  const [settings, whoopConnectedAt, strideConnectedAt, apps, routines, params] = await Promise.all([
    web.settings.get(viewer.userId),
    web.settings.whoopConnectedAt(viewer.userId),
    web.settings.strideConnectedAt(viewer.userId),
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
    <>
      <Nav current="settings" signedIn isOwner={principal.isOwner} />
      <main>
        <PageHeading title="Settings" />

        <Section
          id="connector"
          title="Add Domestique to Claude or ChatGPT"
          description="Add this URL as a custom connector. You'll sign in with Intervals.icu and allow access."
        >
          <CopyField label="Connector URL" value={mcpConnectorUrl()} copyLabel="Copy URL" />
        </Section>

        <Section id="apps" title="Connected apps">
          <ConnectedApps apps={apps} />
        </Section>

        <Section id="services" title="Services">
          <ServiceList>
            <Intervals viewer={viewer} profile={intervalsProfile} />
            <WhoopRow
              available={web.whoopConnect !== null}
              connectedAt={whoopConnectedAt}
              message={whoopMessage}
              directory={web.directory}
              athleteId={principal.athleteId}
            />
            <StrideRow
              oauth={config.stride}
              connected={strideConnectedAt !== null}
              scope={scope}
              message={messageFor(STRIDE_MESSAGES, params.stride)}
            />
            <TrainerRoad calendarUrl={settings.trainerroadCalendarUrl} scope={scope} />
            <Garmin apiKey={settings.garminApiKey} scope={scope} />
          </ServiceList>
        </Section>

        <Section
          id="tasks"
          title="Claude tasks"
          description="Start a Claude Code task when something happens in Intervals.icu or Whoop."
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
    </>
  );
}

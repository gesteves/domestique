import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation.js';
import { getConfig } from '../../auth/middleware.js';
import { ConfirmButton } from '../../components/confirm-button.js';
import { CopyButton } from '../../components/copy-button.js';
import { LocalDate } from '../../components/local-date.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { AddWhoopFieldsForm, TrainerRoadForm } from '../../components/settings-forms.js';
import { RoutineList, type TriggerAvailability } from '../../components/routine-list.js';
import {
  Actions,
  EmptyState,
  Nav,
  Notice,
  PageHeading,
  Reveal,
  Section,
  ServiceList,
  ServiceRow,
  buttonClass,
} from '../../components/ui.js';
import { redisScope, type UserDirectory } from '../../users/directory.js';
import type { ConnectedApp } from '../../users/connected-apps.js';
import { lastRoutineRuns } from '../../webhooks/routine-last-run.js';
import { currentViewer, webServices, type Viewer } from '../../web/session.js';
import {
  disconnectApp,
  disconnectWhoop,
  removeTrainerRoadCalendar,
} from '../../web/settings-actions.js';
import { checkIntervals } from '../../web/intervals-check.js';
import { checkTrainerRoad, LOOKAHEAD_DAYS } from '../../web/trainerroad-check.js';
import { missingWhoopFields } from '../../web/whoop-fields.js';
import { WHOOP_FIELDS } from '../../webhooks/whoop-fields.js';
import { mcpConnectorUrl } from '../../web/urls.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

/** Messages for `?whoop=` after connecting Whoop. */
const WHOOP_MESSAGES: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Whoop connected.', ok: true },
  denied: { text: "You didn't allow access in Whoop, so it isn't connected.", ok: false },
  in_use: { text: 'That Whoop account is already connected to another athlete here.', ok: false },
  error: { text: "Couldn't connect Whoop. Try again.", ok: false },
  fields_added: { text: 'Added the missing fields to Intervals.icu.', ok: true },
};

/** The connector URL and a button to copy it. */
function ConnectorUrl({ url }: { url: string }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between sm:pl-5">
      <p id="connector-url" className="text-lg font-semibold break-all select-all">
        {url}
      </p>
      <div className="shrink-0">
        <CopyButton value={url} selectId="connector-url" label="Copy URL" />
      </div>
    </div>
  );
}

function ConnectedApps({ apps }: { apps: ConnectedApp[] }) {
  if (apps.length === 0) {
    return <EmptyState>No apps connected yet. Once you add the URL above in Claude or ChatGPT, it shows up here.</EmptyState>;
  }
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
      {apps.map((app) => (
        <li key={app.clientId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6">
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
            variant="quiet"
            question={`Disconnect ${app.name}?`}
            detail={`${app.name} can't use Domestique after this, though access it already has lasts up to an hour. To use it again, add the connector again.`}
          />
        </li>
      ))}
    </ul>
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
async function IntervalsRow({ viewer, directory }: { viewer: Viewer; directory: UserDirectory }) {
  const check = await checkIntervals(directory, viewer.principal.athleteId);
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

function Intervals({ viewer, directory }: { viewer: Viewer; directory: UserDirectory }) {
  return (
    <Suspense
      fallback={
        <ServiceRow id="svc-intervals" name="Intervals.icu" status="checking">
          <SignedInAs viewer={viewer} />
        </ServiceRow>
      }
    >
      <IntervalsRow viewer={viewer} directory={directory} />
    </Suspense>
  );
}

/** The Intervals.icu custom fields Whoop data goes into. */
function WhoopFieldList() {
  return (
    <details className="text-[0.9375rem]">
      <summary className="cursor-pointer text-muted hover:text-ink">Which Intervals.icu fields are filled in</summary>
      <div className="mt-3 space-y-3">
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
    </details>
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
      {message && <Notice tone={message.ok ? 'ok' : 'error'}>{message.text}</Notice>}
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
            <a href="/api/connect/whoop/start" className={buttonClass('secondary')}>
              Reconnect
            </a>
            <ConfirmButton
              action={disconnectWhoop}
              label="Disconnect"
              question="Disconnect Whoop?"
              detail="Domestique stops reading your Whoop data and copying it into Intervals.icu. What's already copied stays."
            />
          </>
        ) : (
          <a href="/api/connect/whoop/start" className={buttonClass('primary')}>
            Connect Whoop
          </a>
        )}
      </Actions>
    </ServiceRow>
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
      <TrainerRoadActions configured open={!check.ok} />
    </ServiceRow>
  );
}

function TrainerRoadActions({ configured, open }: { configured: boolean; open?: boolean }) {
  return (
    <Actions>
      <Reveal label="Replace link" open={open}>
        <TrainerRoadForm configured={configured} />
      </Reveal>
      <ConfirmButton
        action={removeTrainerRoadCalendar}
        label="Disconnect"
        question="Disconnect TrainerRoad?"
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

/** The signed-in athlete's connector URL, connected apps and services. */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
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
  const runs = await lastRoutineRuns(routines.map((r) => r.id));
  const whoopMessage = params.whoop ? WHOOP_MESSAGES[params.whoop] : undefined;
  const whoopLinked = whoopConnectedAt !== null;
  const offline = 'Not available on this server.';
  const whoopUnavailable = web.whoopConnect === null ? offline : whoopLinked ? null : 'Connect Whoop first.';
  const unavailable: TriggerAvailability = {
    activity_uploaded: config.intervalsWebhookSecret ? null : offline,
    whoop_recovery: whoopUnavailable,
    whoop_sleep: whoopUnavailable,
  };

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
          <ConnectorUrl url={mcpConnectorUrl()} />
        </Section>

        <Section id="apps" title="Connected apps">
          <ConnectedApps apps={apps} />
        </Section>

        <Section id="services" title="Services">
          <ServiceList>
            <Intervals viewer={viewer} directory={web.directory} />
            <WhoopRow
              available={web.whoopConnect !== null}
              connectedAt={whoopConnectedAt}
              message={whoopMessage}
              directory={web.directory}
              athleteId={principal.athleteId}
            />
            <TrainerRoad calendarUrl={settings.trainerroadCalendarUrl} scope={scope} />
          </ServiceList>
        </Section>

        <Section
          id="tasks"
          title="Claude tasks"
          description="Start a Claude Code task when something happens in Intervals.icu or Whoop."
        >
          <RoutineList
            routines={routines}
            runs={runs}
            unavailable={unavailable}
            whoopLinked={whoopLinked}
            offered={config.intervalsWebhookSecret !== null || web.whoopConnect !== null}
            isOwner={principal.isOwner}
          />
        </Section>
      </main>
    </>
  );
}

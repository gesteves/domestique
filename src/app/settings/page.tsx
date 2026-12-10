import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation.js';
import { getConfig } from '../../auth/middleware.js';
import { Card, Nav } from '../../components/card.js';
import { AnalysisRoutineForm, TrainerRoadForm } from '../../components/settings-forms.js';
import { SignOutButton } from '../../components/sign-out-button.js';
import { currentViewer, webServices } from '../../web/session.js';
import { disconnectWhoop, removeAnalysisRoutine, removeTrainerRoadCalendar } from '../../web/settings-actions.js';
import { mcpConnectorUrl } from '../../web/urls.js';

export const dynamic = 'force-dynamic';

const WHOOP_MESSAGES: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Whoop connected.', ok: true },
  denied: { text: 'Whoop access was not granted.', ok: false },
  in_use: { text: 'That Whoop account is already connected to another Domestique athlete.', ok: false },
  error: { text: 'Connecting Whoop failed. Please try again.', ok: false },
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-2 text-lg font-semibold text-gray-900">{title}</h2>
      {children}
    </section>
  );
}

function RemoveButton({ action, label }: { action: () => Promise<void>; label: string }) {
  return (
    <form action={action}>
      <button type="submit" className="text-sm text-gray-600 underline hover:text-gray-900">
        {label}
      </button>
    </form>
  );
}

/** The signed-in athlete's connections and how to add Domestique to an AI assistant. */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const web = webServices();
  if (!web) notFound();
  const viewer = await currentViewer();
  if (!viewer) redirect('/login');

  const config = getConfig();
  const { principal } = viewer;
  const [settings, whoopUserId, params] = await Promise.all([
    web.settings.get(viewer.userId),
    web.settings.whoopUserId(viewer.userId),
    searchParams,
  ]);
  const whoopMessage = params.whoop ? WHOOP_MESSAGES[params.whoop] : undefined;
  const ownerEnvTrainerRoad = principal.isOwner && !settings.trainerroadCalendarUrl && Boolean(config.trainerRoad);
  const ownerEnvRoutine = principal.isOwner && !settings.analysisRoutine && Boolean(config.workoutAnalysis);

  return (
    <>
      <Nav name={viewer.name} isOwner={principal.isOwner} />
      <Card title="Settings">
        <Section title="Intervals.icu">
          <p>
            Signed in as <strong>{viewer.name}</strong> (athlete {principal.athleteId}).
          </p>
        </Section>

        <Section title="Add Domestique to your AI assistant">
          <p className="mb-2 leading-relaxed">
            In Claude or ChatGPT, add a custom connector with this URL. You'll be asked to sign in and allow access.
          </p>
          <code className="block break-all rounded-md bg-gray-100 p-3 text-sm">{mcpConnectorUrl()}</code>
        </Section>

        <Section title="Whoop">
          {whoopMessage && (
            <p className={`mb-3 rounded-md p-3 text-sm ${whoopMessage.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>
              {whoopMessage.text}
            </p>
          )}
          {!web.whoopConnect ? (
            <p className="text-gray-600">Whoop isn't set up on this server.</p>
          ) : whoopUserId !== null ? (
            <div className="flex flex-wrap items-center gap-4">
              <p>Connected (Whoop user {whoopUserId}).</p>
              <a href="/api/connect/whoop/start" className="text-sm text-gray-600 underline hover:text-gray-900">
                Reconnect
              </a>
              {!principal.isOwner && <RemoveButton action={disconnectWhoop} label="Disconnect" />}
            </div>
          ) : (
            <>
              {principal.isOwner && (
                <p className="mb-3 text-gray-600">Your Whoop is connected through the server setup. Reconnect here to replace those tokens.</p>
              )}
              <a
                href="/api/connect/whoop/start"
                className="inline-block rounded-md bg-red-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-red-700"
              >
                {principal.isOwner ? 'Reconnect Whoop' : 'Connect Whoop'}
              </a>
            </>
          )}
          {web.whoopConnect && (
            <p className="mt-3 text-sm leading-relaxed text-gray-600">
              Whoop strain, sleep performance and recovery are copied into the Intervals.icu custom fields{' '}
              <code>WhoopStrain</code>, <code>WhoopSleepPerformance</code>, <code>WhoopRecovery</code> (wellness) and{' '}
              <code>WhoopWorkoutStrain</code> (activity), for each of them you create.
            </p>
          )}
        </Section>

        <Section title="TrainerRoad">
          <p className="mb-3 leading-relaxed text-gray-700">
            {settings.trainerroadCalendarUrl
              ? 'Your calendar feed is connected.'
              : ownerEnvTrainerRoad
                ? "Using the server's calendar feed. Save one here to replace it."
                : 'Paste the private calendar feed URL from your TrainerRoad calendar settings.'}
          </p>
          <TrainerRoadForm configured={Boolean(settings.trainerroadCalendarUrl)} />
          {settings.trainerroadCalendarUrl && <RemoveButton action={removeTrainerRoadCalendar} label="Remove calendar" />}
        </Section>

        <Section title="Workout analysis">
          <p className="mb-3 leading-relaxed text-gray-700">
            A Claude Code routine that analyzes each new swim, ride, or run.
            {!config.intervalsWebhookSecret && ' Analyses start once the server receives Intervals.icu webhooks.'}
            {ownerEnvRoutine && " Using the server's routine; save one here to replace it."}
          </p>
          <AnalysisRoutineForm configured={Boolean(settings.analysisRoutine)} url={settings.analysisRoutine?.url ?? null} />
          {settings.analysisRoutine && <RemoveButton action={removeAnalysisRoutine} label="Remove routine" />}
        </Section>

        <SignOutButton />
      </Card>
    </>
  );
}

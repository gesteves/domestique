import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Nav } from '../../components/ui.js';

/** Date shown as "Last updated" on the privacy policy. Bump it whenever the text changes. */
const PRIVACY_POLICY_UPDATED = 'December 11, 2026';

const REPO_URL = 'https://github.com/gesteves/domestique';

export const metadata: Metadata = { title: 'Privacy policy' };

function H2({ children }: { children: ReactNode }) {
  return <h2 className="mt-10 mb-3 text-xl font-bold tracking-tight font-stretch-semi-expanded">{children}</h2>;
}

/**
 * GET /privacy (no sign-in, both modes): the privacy policy linked from the
 * Intervals.icu OAuth application. It must describe what Domestique actually
 * does, so update it alongside any change to the data it reads, stores, or
 * sends to third parties.
 */
export default function PrivacyPage() {
  return (
    <>
      <Nav />
      <main className="max-w-prose leading-relaxed [&_li]:pl-1 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6">
        <h1 className="mt-6 text-3xl leading-tight font-extrabold tracking-tight font-stretch-semi-expanded sm:mt-10 sm:text-4xl">
          Domestique Privacy Policy
        </h1>
        <p className="mt-2 text-muted">Last updated {PRIVACY_POLICY_UPDATED}</p>

        <H2>What Domestique is</H2>
        <p>
          Domestique is a personal, open-source{' '}
          <a className="underline" href={REPO_URL}>
            project
          </a>
          , not a commercial service. It is an MCP server that lets AI assistants such as Claude and ChatGPT read your
          training data and act on your behalf. Access is by invitation only: it is used by its operator and a small
          number of invited athletes.
        </p>

        <H2>Data Domestique accesses</H2>
        <p className="mb-3">Only for the services you connect:</p>
        <ul>
          <li>
            <strong>Intervals.icu</strong>: your athlete profile and settings, completed activities and their streams,
            wellness data, calendar (planned workouts, notes, races), fitness and performance curves, and activity
            comments.
          </li>
          <li>
            <strong>Whoop</strong>: recovery, sleep, strain, workouts, and body measurements.
          </li>
          <li>
            <strong>Stride</strong>: your profile, planned and completed sessions and the workouts attached to them,
            calendar notes (races, holidays, illness, injury), and thresholds.
          </li>
          <li>
            <strong>TrainerRoad</strong>: your private calendar feed (planned workouts, annotations, races).
          </li>
        </ul>
        <p className="mt-3">
          Domestique writes to your Intervals.icu account (planned workouts, calendar entries, wellness entries,
          activity updates, and comments) when you ask your AI assistant to, or when you sync TrainerRoad workouts. If
          you connect Whoop, it also copies your Whoop strain, sleep performance, and recovery into Intervals.icu
          custom fields automatically, whenever Whoop scores them, for the fields you have created.
        </p>

        <H2>How it is used</H2>
        <p>
          Your data is used only to answer requests from your own AI assistant and to run the Claude Code tasks you set
          up, which start when you upload an activity or when Whoop scores your recovery or sleep. It is never sold,
          used for advertising, or shared with other users of Domestique.
        </p>

        <H2>What is stored</H2>
        <p>
          Domestique stores your name and Intervals.icu athlete ID, along with the access tokens and settings needed to
          connect your accounts (such as OAuth tokens, encrypted, and your TrainerRoad calendar URL), on its server,
          hosted on Fly.io. Training data is fetched when it is needed rather than copied into a database; a small
          amount of derived data, such as training-phase markers and calendar-note categories, is cached so that it
          does not have to be recomputed.
        </p>

        <H2>Third parties</H2>
        <ul>
          <li>
            <strong>Your AI assistant</strong> (for example Claude or ChatGPT) receives the data that answers your
            requests, under that provider's own privacy policy.
          </li>
          <li>
            <strong>Anthropic</strong> receives the text of workouts you ask Domestique to create, and of TrainerRoad
            calendar notes and race descriptions, to convert or categorize them. If you turn on renaming planned
            sessions, it also receives each planned Stride session's name, description, steps and Stride's
            comments on it, to name it. When one of your Claude Code tasks
            starts, the task you set up receives what started it (such as the activity's ID, name, sport, and start
            time, or the date Whoop scored), and reads the rest of your data through Domestique.
          </li>
          <li>
            <strong>Google Maps Platform</strong> receives locations to look up weather, air quality, pollen,
            elevation, and time zones.
          </li>
          <li>
            <strong>Bugsnag</strong> receives error reports, which can include details of the failed request.
            Credentials are removed first.
          </li>
          <li>
            <strong>Fly.io</strong> hosts the server.
          </li>
        </ul>

        <H2>Disconnecting and deletion</H2>
        <p>
          You can disconnect Whoop, Stride, your TrainerRoad calendar, your connected AI apps, and your tasks at any time on
          Domestique's settings page, or revoke Domestique's access from your Intervals.icu settings or your Whoop
          or Stride account. Revoking access stops all further reads, writes, and webhooks for your account. To have your stored
          tokens and settings deleted, contact the operator.
        </p>

        <H2>Contact</H2>
        <p>
          Questions or deletion requests: open an issue at{' '}
          <a className="underline" href={`${REPO_URL}/issues`}>
            {`${REPO_URL.replace('https://', '')}/issues`}
          </a>
          .
        </p>
      </main>
    </>
  );
}

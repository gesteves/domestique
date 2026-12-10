import { redirect } from 'next/navigation.js';
import { Card, Nav } from '../components/card.js';
import { SignInButton } from '../components/sign-in-button.js';
import { currentViewer, webServices } from '../web/session.js';

export const dynamic = 'force-dynamic';

const REPO_URL = 'https://github.com/gesteves/domestique';

export default async function HomePage() {
  // Until sign-in is enabled there's nothing to show here.
  if (!webServices()) redirect(REPO_URL);
  const viewer = await currentViewer();
  if (viewer) redirect('/settings');

  return (
    <>
      <Nav />
      <Card title="Domestique">
        <p className="mb-4 leading-relaxed">
          Domestique lets AI assistants such as Claude and ChatGPT read your Intervals.icu training data and act
          on it for you. It's a small, invite-only{' '}
          <a href={REPO_URL} className="text-blue-600 underline">
            open-source project
          </a>
          .
        </p>
        <p className="mb-6 leading-relaxed">If you've been invited, sign in with your Intervals.icu account.</p>
        <SignInButton />
        <p className="mt-6 text-sm text-gray-500">
          <a href="/privacy" className="underline">
            Privacy policy
          </a>
        </p>
      </Card>
    </>
  );
}

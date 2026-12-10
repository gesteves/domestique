import { notFound } from 'next/navigation.js';
import { Card, Nav } from '../../components/card.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { signInErrorMessage, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';

/**
 * Sign-in page, also the OAuth server's `loginPage`: an MCP connector that
 * needs a signed-in athlete lands here with its signed authorization query,
 * and signing in continues that authorization.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (!webServices()) notFound();
  const params = await searchParams;
  const error = signInErrorMessage(params.error);
  const connecting = Boolean(params.client_id);

  return (
    <>
      <Nav />
      <Card title="Sign in">
        {error && <p className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <p className="mb-6 leading-relaxed">
          {connecting
            ? 'To connect your AI assistant to Domestique, first sign in with your Intervals.icu account.'
            : 'Sign in with your Intervals.icu account.'}
        </p>
        <SignInButton />
      </Card>
    </>
  );
}

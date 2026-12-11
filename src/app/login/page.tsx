import { notFound } from 'next/navigation.js';
import { Card, Nav } from '../../components/card.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { signInErrorMessage, webServices } from '../../web/session.js';

export const dynamic = 'force-dynamic';

/**
 * Sign-in page, also the OAuth server's `loginPage`: an MCP connector that
 * needs a signed-in athlete lands here with its signed authorization query,
 * and signing in continues that authorization. It explains nothing on
 * purpose: just the button, and why a sign-in failed. 404 in single-user mode.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  if (!webServices()) notFound();
  const error = signInErrorMessage((await searchParams).error);

  return (
    <>
      <Nav />
      <Card>
        {error && <p className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <SignInButton />
      </Card>
    </>
  );
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation.js';
import { Nav, Notice, PageHeading } from '../../components/ui.js';
import { SignInButton } from '../../components/sign-in-button.js';
import { oauthClientName } from '../../web/oauth-client.js';
import { signInErrorMessage, webServices } from '../../web/session.js';
import { param, safeReturnPath, type SearchParams } from '../../web/urls.js';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

/**
 * Sign-in page, also the OAuth server's `loginPage`: an MCP connector that
 * needs a signed-in athlete lands here with its signed authorization query
 * (`client_id`, `sig`, …), and signing in continues that authorization.
 * Otherwise sign-in goes to `next`, a path on this site (a task's page, say),
 * or the settings page. 404 in single-user mode.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const web = webServices();
  if (!web) notFound();
  const params = await searchParams;
  const error = signInErrorMessage(param(params.error));
  const next = safeReturnPath(params.next) ?? undefined;
  const connecting = params.sig ? ((await oauthClientName(web, param(params.client_id))) ?? 'your app') : null;

  return (
    <>
      <Nav />
      <main className="max-w-prose">
        <PageHeading title={connecting ? `Sign in to connect ${connecting}` : 'Sign in to Domestique'}>
          {connecting ? (
            <p>Sign in with Intervals.icu, then allow {connecting} to use your training data.</p>
          ) : (
            <p>
              Domestique lets Claude and ChatGPT use your training data from Intervals.icu, Whoop, Stride and TrainerRoad.
              Sign-in is by invitation.
            </p>
          )}
        </PageHeading>
        {error && (
          <div className="mb-6">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
        <SignInButton callbackURL={next} />
      </main>
    </>
  );
}

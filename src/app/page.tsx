import { redirect } from 'next/navigation.js';
import { currentViewer, webServices } from '../web/session.js';

export const dynamic = 'force-dynamic';

const REPO_URL = 'https://github.com/gesteves/domestique';

/**
 * No landing page. In sign-in mode, signed-in athletes go to their settings
 * and anyone else to sign-in; in single-user mode, to the repository.
 */
export default async function HomePage() {
  if (!webServices()) redirect(REPO_URL);
  const viewer = await currentViewer();
  redirect(viewer ? '/settings' : '/login');
}

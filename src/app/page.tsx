import { redirect } from 'next/navigation.js';
import { currentViewer } from '../web/session.js';

export const dynamic = 'force-dynamic';

/** No landing page: signed-in athletes go to their settings, anyone else to sign-in. */
export default async function HomePage() {
  const viewer = await currentViewer();
  redirect(viewer ? '/settings' : '/login');
}

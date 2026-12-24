import { cache } from 'react';
import { headers } from 'next/headers.js';
import { getApp, type WebServices } from '../http/app.js';
import type { Principal } from '../users/directory.js';

/** The signed-in athlete viewing a page. */
export interface Viewer {
  userId: string;
  name: string;
  principal: Principal;
}

/** Sign-in, users, invites and settings; null in single-user mode. */
export function webServices(): WebServices | null {
  return getApp().web;
}

/**
 * The signed-in, still-invited athlete for the current request, or null.
 * Someone whose invite was withdrawn is treated as signed out. Looked up once
 * per render, since the layout and the page both ask.
 */
export const currentViewer = cache(async (): Promise<Viewer | null> => {
  const web = webServices();
  if (!web) return null;
  const session = await web.auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const principal = await web.directory.principalForUser(session.user.id);
  if (!principal) return null;
  return { userId: session.user.id, name: session.user.name, principal };
});

/** What to tell an athlete about the `error` code Better Auth puts on the login page URL. */
export function signInErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  switch (code) {
    case 'not_invited':
      return "This Intervals.icu account doesn't have an invite. Ask the person who runs this Domestique server to invite you.";
    case 'access_denied':
      return "Sign-in canceled. You didn't allow access in Intervals.icu.";
    default:
      return "Sign-in didn't work. Try again.";
  }
}

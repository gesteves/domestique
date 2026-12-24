'use client';

import { usePathname } from 'next/navigation.js';
import { SignOutButton } from './sign-out-button.js';

/** Pages in the middle of signing in or connecting an app: links elsewhere would only lead away. */
const FOCUSED = ['/login', '/consent'];

/** The site header, in the layout: the wordmark, and for a signed-in athlete, their pages and sign-out. */
export function SiteHeader({ signedIn, isOwner }: { signedIn: boolean; isOwner: boolean }) {
  const path = usePathname();
  const link = (href: string, label: string) => (
    <a
      href={href}
      aria-current={path === href ? 'page' : path?.startsWith(`${href}/`) ? 'true' : undefined}
      className="inline-flex min-h-11 items-center rounded-sm px-2 text-muted hover:text-ink aria-[current]:font-semibold aria-[current]:text-ink"
    >
      {label}
    </a>
  );
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 py-4">
      <a href="/" className="inline-flex min-h-11 items-center text-xl font-black tracking-tight font-stretch-expanded">
        Domestique
      </a>
      {signedIn && !FOCUSED.includes(path ?? '') && (
        <nav aria-label="Account" className="-mx-2 flex items-center gap-2 text-[0.9375rem]">
          {link('/settings', 'Settings')}
          {isOwner && link('/admin', 'Athletes')}
          <SignOutButton />
        </nav>
      )}
    </header>
  );
}

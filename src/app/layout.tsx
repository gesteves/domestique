import type { Metadata } from 'next';
import { Archivo } from 'next/font/google';
import { headers } from 'next/headers.js';
import type { ReactNode } from 'react';
import { WebAwesome } from '../components/web-awesome.js';
import { SiteHeader } from '../components/site-header.js';
import { Toaster } from '../components/wa.js';
import { currentViewer } from '../web/session.js';
import './globals.css';

const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo', display: 'swap' });

const REPO_URL = 'https://github.com/gesteves/domestique';

export const metadata: Metadata = {
  title: { default: 'Domestique', template: '%s – Domestique' },
  description: 'Lets Claude and ChatGPT use your training data from Intervals.icu, Whoop and TrainerRoad.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request makes every page render per request, which the
  // nonce in src/proxy.ts needs: a page prerendered at build time would carry
  // scripts without it, and the policy would block them.
  await headers();
  const viewer = await currentViewer().catch(() => null); // Not worth losing the page over.
  return (
    <html lang="en" className={`wa-theme-default wa-light ${archivo.variable}`}>
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
        <WebAwesome />
        <a
          href="#content"
          className="sr-only rounded-sm bg-ink text-surface focus:not-sr-only focus:fixed focus:px-4 focus:py-3 focus:top-3 focus:left-3 focus:z-10"
        >
          Skip to content
        </a>
        <div className="mx-auto flex min-h-screen max-w-2xl flex-col px-5 sm:px-8">
          <SiteHeader signedIn={viewer !== null} isOwner={viewer?.principal.isOwner ?? false} />
          <div id="content" tabIndex={-1} className="flex-1 outline-none">
            {children}
          </div>
          <footer className="mt-16 flex gap-4 border-t border-line py-5 text-sm text-muted">
            <a href="/privacy" className="-mx-1 inline-flex min-h-11 items-center px-1 hover:text-ink hover:underline">
              Privacy
            </a>
            <a href={REPO_URL} className="-mx-1 inline-flex min-h-11 items-center px-1 hover:text-ink hover:underline">
              Source code
            </a>
          </footer>
        </div>
        <Toaster />
      </body>
    </html>
  );
}

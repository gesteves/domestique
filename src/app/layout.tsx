import type { Metadata } from 'next';
import { Archivo } from 'next/font/google';
import { headers } from 'next/headers.js';
import type { ReactNode } from 'react';
import { WebAwesome } from '../components/web-awesome.js';
import { Toaster } from '../components/wa.js';
import './globals.css';

const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo', display: 'swap' });

const REPO_URL = 'https://github.com/gesteves/domestique';

export const metadata: Metadata = {
  title: { default: 'Domestique', template: '%s – Domestique' },
  description: 'Lets Claude and ChatGPT use your training data from Intervals.icu, Whoop, Stride and TrainerRoad.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request makes every page render per request, which the
  // nonce in src/proxy.ts needs: a page prerendered at build time would carry
  // scripts without it, and the policy would block them.
  await headers();
  return (
    <html lang="en" className={`wa-theme-default wa-light ${archivo.variable}`}>
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
        <WebAwesome />
        <div className="mx-auto flex min-h-screen max-w-2xl flex-col px-5 sm:px-8">
          <div className="flex-1">{children}</div>
          <footer className="mt-16 flex gap-6 border-t border-line py-8 text-sm text-muted">
            <a href="/privacy" className="hover:text-ink hover:underline">
              Privacy
            </a>
            <a href={REPO_URL} className="hover:text-ink hover:underline">
              Source code
            </a>
          </footer>
        </div>
        <Toaster />
      </body>
    </html>
  );
}

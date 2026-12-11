import type { Metadata } from 'next';
import { Archivo } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo', display: 'swap' });

const REPO_URL = 'https://github.com/gesteves/domestique';

export const metadata: Metadata = {
  title: { default: 'Domestique', template: '%s – Domestique' },
  description: 'Lets Claude and ChatGPT use your training data from Intervals.icu, Whoop and TrainerRoad.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="min-h-screen bg-paper font-sans text-ink antialiased">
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
      </body>
    </html>
  );
}

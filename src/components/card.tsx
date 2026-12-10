import type { ReactNode } from 'react';

/** The white panel every page sits in. */
export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="mb-6 rounded-lg bg-white p-8 shadow-lg">
      {title && <h1 className="mb-4 text-2xl font-semibold text-gray-900">{title}</h1>}
      {children}
    </section>
  );
}

/** Small header with the site name and the signed-in athlete's links. */
export function Nav({ name, isOwner }: { name?: string; isOwner?: boolean }) {
  return (
    <nav className="mb-6 flex items-center justify-between text-sm text-gray-600">
      <a href="/" className="font-semibold text-gray-900">
        Domestique
      </a>
      {name && (
        <span className="flex gap-4">
          <a href="/settings" className="hover:text-gray-900">
            Settings
          </a>
          {isOwner && (
            <a href="/admin" className="hover:text-gray-900">
              Admin
            </a>
          )}
        </span>
      )}
    </nav>
  );
}

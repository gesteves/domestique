'use client';

import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import type { IconName } from './icons.js';

type Listeners = Record<string, (event: Event) => void>;

/**
 * A callback ref that adds `wa-*` event listeners. React hydration doesn't
 * attach `onwa-*` props on server-rendered tags, so use this instead. The
 * event names must not change between renders; the handlers can.
 */
export function useWaEvents<T extends HTMLElement>(listeners: Listeners) {
  const latest = useRef(listeners);
  useEffect(() => {
    latest.current = listeners;
  });
  return useCallback((el: T | null) => {
    if (!el) return;
    const added = Object.keys(latest.current).map((type) => {
      const fn = (event: Event) => latest.current[type]?.(event);
      el.addEventListener(type, fn);
      return [type, fn] as const;
    });
    return () => {
      for (const [type, fn] of added) el.removeEventListener(type, fn);
    };
  }, []);
}

export type ToastVariant = 'success' | 'warning' | 'danger' | 'neutral';

interface WaToast extends HTMLElement {
  create(message: string, options?: { variant?: ToastVariant; icon?: string; duration?: number }): Promise<HTMLElement>;
}

const TOAST_ICONS: Record<ToastVariant, IconName> = {
  success: 'circle-check',
  warning: 'triangle-exclamation',
  danger: 'circle-exclamation',
  neutral: 'circle-info',
};

let toaster: WaToast | null = null;
const queued: [string, ToastVariant][] = [];

async function show(el: WaToast, message: string, variant: ToastVariant) {
  await customElements.whenDefined('wa-toast');
  // Text only, never HTML: names in messages come from athletes.
  await el.create(message, { variant, icon: TOAST_ICONS[variant] });
}

/**
 * Says briefly that something worked. For errors, use a callout in the form
 * instead: a toast goes away and can be missed.
 */
export function toast(message: string, variant: ToastVariant = 'success') {
  if (toaster) void show(toaster, message, variant);
  else queued.push([message, variant]);
}

/** The page's one `<wa-toast>`, in the layout. */
export function Toaster() {
  const ref = useCallback((el: HTMLElement | null) => {
    toaster = el as WaToast | null;
    if (!toaster) return;
    for (const [message, variant] of queued.splice(0)) void show(toaster, message, variant);
  }, []);
  return <wa-toast suppressHydrationWarning ref={ref} placement="bottom-center"></wa-toast>;
}

/**
 * Shows a toast once when the page loads (e.g. "Whoop connected." after the
 * OAuth redirect), then takes `param` off the URL so a reload doesn't repeat it.
 */
export function FlashToast({ message, variant = 'success', param }: { message: string; variant?: ToastVariant; param: string }) {
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    toast(message, variant);
    const url = new URL(window.location.href);
    url.searchParams.delete(param);
    window.history.replaceState(window.history.state, '', url);
  }, [message, variant, param]);
  return null;
}

/** Closes the dialog a form is in, if it's in one. */
const DialogClose = createContext<(() => void) | null>(null);

export const DialogCloseProvider = DialogClose.Provider;

/** For a form in a {@link FormDialog}: a function that closes it, or null. */
export function useCloseDialog(): (() => void) | null {
  return useContext(DialogClose);
}

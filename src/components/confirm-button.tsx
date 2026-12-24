'use client';

import { unstable_rethrow } from 'next/navigation.js';
import { useActionState, useId, useState, useTransition, type ReactNode } from 'react';
import type { IconName } from './icons.js';
import { Button, Notice, type ButtonProps } from './ui.js';
import { DialogCloseProvider, toast, useWaEvents } from './wa.js';

/** The button that opens a dialog. */
export interface DialogTrigger {
  label: string;
  icon?: IconName;
  variant?: ButtonProps['variant'];
  appearance?: ButtonProps['appearance'];
}

/**
 * A `<wa-dialog>` with the button that opens it. Its content mounts fresh
 * each time it opens, so a form never shows what was typed or said last time.
 */
function TriggeredDialog({
  trigger,
  label,
  defaultOpen = false,
  width,
  lightDismiss = false,
  children,
}: {
  trigger: DialogTrigger;
  label: string;
  defaultOpen?: boolean;
  width?: string;
  /** Close on a click outside. Not for a form: a stray click would discard what was typed. */
  lightDismiss?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [opened, setOpened] = useState(defaultOpen ? 1 : 0);
  const ref = useWaEvents<HTMLElement>({
    // Only this dialog's own: events from the fields in it bubble up too.
    'wa-after-hide': (event) => {
      if (event.target === event.currentTarget) setOpen(false);
    },
  });
  const close = () => setOpen(false);
  return (
    <>
      <Button
        variant={trigger.variant}
        appearance={trigger.appearance}
        icon={trigger.icon}
        onClick={() => {
          setOpened((n) => n + 1);
          setOpen(true);
        }}
      >
        {trigger.label}
      </Button>
      <wa-dialog
        suppressHydrationWarning
        ref={ref}
        open={open}
        label={label}
        light-dismiss={lightDismiss}
        style={width ? { '--width': width } : undefined}
      >
        {opened > 0 && (
          <DialogCloseProvider value={close} key={opened}>
            {children(close)}
          </DialogCloseProvider>
        )}
      </wa-dialog>
    </>
  );
}

/**
 * A form in a dialog: Connect Garmin, Add task, Edit, Run now. The form closes
 * the dialog itself when it's done (useCloseDialog), and puts its submit
 * button in the dialog's footer.
 */
export function FormDialog({
  trigger,
  label,
  defaultOpen,
  children,
}: {
  trigger: DialogTrigger;
  /** The dialog's title. */
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <TriggeredDialog trigger={trigger} label={label} defaultOpen={defaultOpen} width="36rem">
      {() => children}
    </TriggeredDialog>
  );
}

function ConfirmForm({
  action,
  confirmLabel,
  detail,
  fields,
  done,
  failure,
  icon,
  close,
}: {
  action: (form: FormData) => void | Promise<void>;
  confirmLabel: string;
  detail?: ReactNode;
  fields: Record<string, string>;
  done?: string;
  failure: string;
  icon: IconName;
  close: () => void;
}) {
  const id = useId();
  const [failed, submit, pending] = useActionState(async (_: boolean, form: FormData) => {
    try {
      await action(form);
    } catch (error) {
      // A redirect (e.g. to sign in) is Next.js's to handle, not a failure.
      unstable_rethrow(error);
      return true;
    }
    close();
    if (done) toast(done);
    return false;
  }, false);
  return (
    <>
      <form id={id} action={submit} className="space-y-4">
        {Object.entries(fields).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {detail && <p className="leading-relaxed text-muted">{detail}</p>}
        {failed && <Notice tone="error">{failure}</Notice>}
      </form>
      <Button slot="footer" appearance="plain" onClick={close}>
        Cancel
      </Button>
      <Button slot="footer" variant="danger" icon={icon} type="submit" form={id} loading={pending}>
        {confirmLabel}
      </Button>
    </>
  );
}

/**
 * A destructive action in two steps: the button, outlined in red, opens a dialog that asks,
 * with the consequence, and only its confirm button submits `action`.
 */
export function ConfirmButton({
  action,
  label,
  confirmLabel = label,
  question,
  detail,
  fields = {},
  done,
  failure,
  icon,
}: {
  action: (form: FormData) => void | Promise<void>;
  /** The button that opens the dialog, e.g. "Disconnect". */
  label: string;
  /** The dialog's confirm button, e.g. "Delete task". */
  confirmLabel?: string;
  /** The dialog's title, e.g. "Disconnect Whoop?" */
  question: string;
  /** What happens, in a sentence. */
  detail?: ReactNode;
  /** Hidden form fields. */
  fields?: Record<string, string>;
  /** A toast once it's done, e.g. "Task deleted." */
  done?: string;
  /** What to say when it fails, e.g. "Couldn't delete the task. Try again, or reload the page." */
  failure: string;
  icon: IconName;
}) {
  return (
    <TriggeredDialog trigger={{ label, icon, variant: 'danger', appearance: 'outlined' }} label={question} lightDismiss>
      {(close) => <ConfirmForm action={action} confirmLabel={confirmLabel} detail={detail} fields={fields} done={done} failure={failure} icon={icon} close={close} />}
    </TriggeredDialog>
  );
}

/**
 * An action that needs no confirming, such as Pause: the button sends
 * `action` the fields, then says it's done in a toast.
 */
export function ActionButton({
  action,
  label,
  fields = {},
  done,
  failure,
  icon,
  variant,
}: {
  action: (form: FormData) => void | Promise<void>;
  label: string;
  /** The fields the action reads. */
  fields?: Record<string, string>;
  /** A toast once it's done, e.g. "Task paused." */
  done?: string;
  /** What to say when it fails. */
  failure: string;
  icon?: IconName;
  variant?: ButtonProps['variant'];
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={variant}
      icon={icon}
      loading={pending}
      onClick={() =>
        startTransition(async () => {
          const form = new FormData();
          for (const [name, value] of Object.entries(fields)) form.set(name, value);
          try {
            await action(form);
          } catch (error) {
            unstable_rethrow(error);
            toast(failure, 'danger');
            return;
          }
          if (done) toast(done);
        })
      }
    >
      {label}
    </Button>
  );
}

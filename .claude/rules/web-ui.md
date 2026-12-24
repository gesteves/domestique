---
paths:
  - "src/app/**"
  - "src/components/**"
  - "src/web/**"
  - "src/types/web-awesome.d.ts"
  - "scripts/build-web-awesome-css.mjs"
  - "tests/web/**"
---

# Web pages (sign-in mode)

Pages are server components in `src/app/`, client pieces in `src/components/` (shared building blocks in `components/ui.tsx`), server-side helpers and actions in `src/web/`. The UI is Web Awesome Pro and Font Awesome Pro, devDependencies from private registries: the CSS is generated and the client JS bundled at build time.

- **Never `@import 'tailwindcss'` whole.** Its preflight resets the components' padding and borders (a page rule beats a `:host` rule). `globals.css` imports Tailwind in parts, with the preflight from `generated/base.css`, which skips every `wa-*` tag. `npm run build:css` (run by `dev` and `build`) writes it and `generated/wa-theme.css`; `generated/` is gitignored.
- **Domestique's look lives in `globals.css`** as `--wa-*` overrides: set every brand, neutral and status token the pages use, or it keeps the theme's blue. Style a component only through its attributes, its `--wa-*` custom properties and its documented parts (the package's own skills are in `node_modules/@web.awesome.me/webawesome-pro/dist/skills/`).
- **A new tag** goes in `components/web-awesome.tsx` (registration imports) and `types/web-awesome.d.ts` (its JSX type). In JSX every `<wa-*>` starts with `suppressHydrationWarning`, since elements set their own attributes when they upgrade; `tests/web/wa-tags.test.ts` checks all three.
- **Events:** attach `wa-*` and `change` listeners with `useWaEvents` (`components/wa.tsx`), not `onwa-*` props: hydration doesn't attach those. WA form controls take part in native `FormData`, so server actions read them like inputs; `wa-button` defaults to `type="button"`, and `form` ties a footer button to its form.
- **Icons** are Font Awesome Pro (regular), bundled as data URIs: add each one to `components/icons.ts`. `Icon` and `Button`'s `icon` take only those names.
- **Header:** `SiteHeader` is in the layout, so every page has it; pages render only their `<main>`.
- **Patterns:** forms that only some people need open in a dialog (`FormDialog`; submit button in the footer with `FormButtons`, `useFormAction` for the toast and closing; `onReset={keepInput}` on the `<form>`, or React clears it when a save fails); only confirmations close on a click outside; destructive actions confirm in a dialog (`ConfirmButton`); success is a toast (`toast()`), sent when the action answers rather than in an effect, since the refreshed page may have replaced the form by then; an action's error names its `field`, and shows there with focus (`useFieldErrors`), or at the top of the form when it's about all of it (`FormError`); apps, services, tasks and athletes are all a `Row` in a `RowList`, with a `StatusBadge` (an icon and a word) and `Actions`, where disconnecting, removing and deleting are red outlined buttons with an icon (`ConfirmButton`).
- **Copy** is plain and short: sentence case, verbs on buttons, the same verb for the same action everywhere (Connect / Disconnect for apps and services, Add / Edit / Delete for tasks, Invite / Remove for athletes), and errors that say what failed and what to do next. One word for each thing: app, service, task, trigger URL, token. Badges: red "Not working" is for access, a link, a key or a token that stopped working; amber is for what won't run or might not be working ("Needs attention" for what the athlete can finish or fix, "Paused", "Couldn't check" for a service that didn't answer); gray is for what needs nothing from them.

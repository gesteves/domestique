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
- **Patterns:** forms that only some people need open in a dialog (`FormDialog`; submit button in the footer with `FormButtons`, close with `useDone`; `onReset={keepInput}` on the `<form>`, or React clears it when a save fails); only confirmations close on a click outside; destructive actions confirm in a dialog (`ConfirmButton`); success is a toast (`toast()`), errors stay in the form as a callout (`Notice`); statuses are a `wa-badge` with an icon and a word.
- **Copy** is plain and short: sentence case, verbs on buttons, the same verb for the same action everywhere (Connect / Disconnect for services, Add / Edit / Delete for tasks), and errors that say what to do next.

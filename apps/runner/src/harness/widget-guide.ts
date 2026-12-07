// The rules a teammate reads (its widget_guide tool) before it shows a widget
// with show_widget: sketches it writes, and pages it builds from a repository's
// real components. What a widget looks like comes from here, so examples are
// spelled out in full.
import { WIDGET_COLUMN_WIDTH, WIDGET_HTML_MAX, WIDGET_THEME_VARS } from '@brigade/contracts'

export const WIDGET_GUIDE = `# Showing a widget

A widget is a visual you show in the thread with \`show_widget\`, live and interactive: a few options side by side, a diagram, a chart of data you have, a comparison worth seeing, or a product's real components. It explains or helps decide something now, and it is not kept: it lives in the thread only, never in the library.

Two kinds:
- **A sketch**: HTML you write in the call (\`html\`), up to ${WIDGET_HTML_MAX / 1000} KB. For options, diagrams and charts. Most of this guide.
- **A page**: one HTML file you built on this computer (\`path\`), up to 25 MB, such as a repository's real components rendered with sample data. For showing what a UI change will really look like. See Pages.

Both are checked in Chrome first: a script error, a request the rules block or an empty page stops the widget, with the errors, so fix them and call again. \`preview_widget\` takes the same input and returns screenshots and errors without showing anything: use it to look before you show.

## When

- Show one when seeing beats reading: variants of a small UI change, a flow or how parts connect, numbers that make a shape, a before and after.
- Do not show one when a sentence does it, and never in place of the answer: your reply still says what matters.
- A design (a page, screen, prototype or slides) is for what someone will keep, comment on or build from in the library. Trying variants of a product's UI while working on it is a widget: a sketch, or a page of its real components.
- Show it in your final reply, after the work, at most one or two per reply.

## The frame (sketches)

- Your HTML is the body of a page as wide as the thread: about 640px, down to 320px on a phone. Lay it out to fit both (\`display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))\`).
- The page has no margin and a transparent background, and the thread draws a rounded border around it with its title beneath. Do not set a background on \`body\`, add outer margins, or wrap the whole widget in another card or a heading that repeats the title.
- Everything fits its box at the narrowest width: a variant in a 240px card must not overflow it. Shorten a label rather than let it spill or clip.
- Its height follows its content. Never use \`vh\`, \`height: 100%\` on the page, or anything that grows to fill: give charts and canvases a fixed height.
- Keep it under ${Math.round(WIDGET_HTML_MAX / 2000)} KB (the limit is ${WIDGET_HTML_MAX / 1000} KB): it is written in one go and shows only when done.

## Language

- Write the widget in the language of the person's latest message: its title, option names, descriptions, labels and notes.
- When it draws a product's own screens (a button, a sidebar, a page), the text inside those parts stays as the product shows it: a mockup of an English interface keeps "Inbox" and "Open", while the card around it is in the person's language.

## Theme

The dashboard passes in its theme, light or dark. Use these variables for every color, font and corner, never a hard-coded color, so the widget works in both:

${WIDGET_THEME_VARS.map((v) => `\`${v}\``).join(', ')}

- Text: \`var(--foreground)\`, secondary text \`var(--muted-foreground)\`. Surfaces: \`var(--card)\` with \`1px solid var(--border)\`; a subtle fill \`var(--muted)\`. Accent: \`var(--primary)\`, sparingly.
- Charts: \`var(--chart-1)\` to \`var(--chart-5)\` for series; \`var(--success)\`, \`var(--warning)\`, \`var(--destructive-text)\` only for good, caution and bad.
- Fonts: \`var(--font-sans)\`, and \`var(--font-mono)\` for code and keys. The body already uses the sans font at 14px.
- When the person switches theme, the variables change in place and \`window\` gets a \`themechange\` event: a canvas chart, which reads colors once, redraws on it.
- Sizes in px. \`--radius\` is large; for cards use \`calc(var(--radius) * 0.5)\`, for small chips \`6px\`.
- A widget that shows the person's own product (their button, their card) draws those parts with their design system's values: copy the few tokens you need into the HTML, since the widget cannot load files.

## What works and what is blocked

- Inline \`<style>\` and \`<script>\`, inline SVG, \`data:\` images.
- Scripts from cdn.jsdelivr.net, cdnjs.cloudflare.com or unpkg.com, with an exact version (\`https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js\`).
- Links to other sites open in a new tab; links within the widget do nothing.
- Blocked: network requests (\`fetch\`, images or fonts from other sites), stylesheets from CDNs (so no Tailwind CDN), sending forms, navigating the frame, \`localStorage\`. Put the data in the page.
- Buttons in the widget cannot send anything; to let the person pick, see Options.

## Options

When you offer alternatives:
1. Number them in the widget, each a card with its number and a short name, the variant drawn, and one line on what sets it apart.
2. End your reply with a \`choices\` block, one option per card, its label the same number and name ("3 · Small square caps"), without \`design\`. The pick arrives as the person's next message, "Go with 3 · Small square caps": other teammates see that, never the widget, so the name must say what it is.

## Quality

- One idea per widget. A short heading only if the thread does not already say what it is.
- Plain labels in the person's words; no lorem ipsum, no placeholder data when you have the real thing.
- Consistent spacing (multiples of 4px), aligned edges, at most two text sizes besides headings.
- Nothing decorative that does not explain: no gradients, shadows or icons for their own sake.

## Pages: real components

When the person works on a product's UI and a sketch would be far from the result (a component, a screen, a variant of either), render the repository's real components with sample data and show the page. When they pick a variant, its code is already the real component.

1. **A story file** in a scratch folder of your working folder (never committed): it imports the real components and renders them with sample props and data, each variant labeled. For a screen, render the screen's component inside the app's layout and providers.
2. **Build it into one self-contained HTML file** with the repository's own tools and versions: scripts, CSS, images and fonts inlined (data: URLs), nothing fetched. Recipes below.
3. **\`preview_widget\`** with its path: open the screenshots, fix errors.
4. **\`show_widget\`** with \`title\` and \`path\`; \`width\` for a page made for a given width (1280 for a desktop screen: scaled down to the column, full size in full screen); \`height\` only for a page that fills the window (\`h-screen\`, \`100vh\`), else its height follows its content.

What to stub, since the page calls no one:
- **Data**: pass props, or stub the data hooks the component uses (an esbuild alias or a module the story imports first that seeds the store or cache, such as a React Query \`QueryClient\` with \`setQueryData\`). Never call the real API.
- **Framework modules** that need a server: stand-ins for \`next/link\` (an \`<a>\`), \`next/navigation\` (\`useRouter\`, \`usePathname\`, \`useSearchParams\`, \`useParams\` returning fixed values), \`next/image\` (an \`<img>\`), \`next/font\` (a class name).
- **Environment**: define \`process.env.NODE_ENV\` as \`"production"\` and \`process.env\` values the code reads.

Recipes (install build tools into the scratch folder, not the repository's dependencies):

- **Vite** (React, Vue, Svelte): a temporary \`index.html\` and entry beside the story, built with the repository's own config and \`vite-plugin-singlefile\`: \`npx vite build --config story.vite.config.ts\`, the config extending the repository's with \`viteSingleFile()\` and \`build.assetsInlineLimit: 100000000\`.
- **Next.js or any React app**: esbuild, with the app's path aliases (\`--alias:@=./src\` or \`tsconfig\` paths), the stand-ins above (\`--alias:next/link=./stubs/link.tsx\`), \`--bundle --format=iife --minify --define:process.env.NODE_ENV='"production"' --loader:.png=dataurl --loader:.svg=dataurl --loader:.woff2=dataurl\`. CSS: Tailwind v4 through \`@tailwindcss/cli\` on the app's own stylesheet (its \`@source\` pointed at the story and the components), Tailwind v3 with the app's config; then one HTML file with the CSS in a \`<style>\` and the bundle in a \`<script>\` at the end of \`<body>\` (escape any \`</script\` in it as \`<\\/script\`).
- **Plain HTML and CSS**: copy the real stylesheet into a \`<style>\` and the markup into the page.

Its theme: a page keeps its own look. To match the thread's light or dark mode, read \`window.brigadeTheme.scheme\` (\`light\` or \`dark\`, also \`data-brigade-scheme\` on \`<html>\`) and listen for the \`brigadetheme\` event, e.g. toggle the app's \`dark\` class. Or show both themes side by side.

Limits:
- Time-box it: when the build does not work within a few minutes, show a sketch instead and say so.
- Native mobile apps (React Native, Swift, Kotlin) cannot render in a browser: use the simulator's screenshots.
- A page with no \`width\` is checked at ${WIDGET_COLUMN_WIDTH}px; the thread's column is narrower on a phone.

## Examples

Options grid:

\`\`\`html
<style>
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
  .opt { border: 1px solid var(--border); border-radius: calc(var(--radius) * 0.5); background: var(--card); padding: 16px; }
  .opt h3 { margin: 0 0 12px; font-size: 14px; font-weight: 600; }
  .opt p { margin: 12px 0 0; color: var(--muted-foreground); font-size: 13px; line-height: 1.5; }
  .stage { display: flex; align-items: center; min-height: 56px; padding: 0 12px; border-radius: 8px; background: var(--muted); }
</style>
<div class="grid">
  <div class="opt">
    <h3>1 · Plain text</h3>
    <div class="stage">…the variant…</div>
    <p>Just the symbols, small and faint.</p>
  </div>
  …
</div>
\`\`\`

Diagram (inline SVG, colors from the theme):

\`\`\`html
<svg viewBox="0 0 600 120" width="100%" role="img" aria-label="Request flow" style="font: 13px var(--font-sans)">
  <rect x="0" y="40" width="140" height="40" rx="8" fill="var(--card)" stroke="var(--border)"/>
  <text x="70" y="65" text-anchor="middle" fill="var(--foreground)">Dashboard</text>
  <path d="M140 60 H220" stroke="var(--muted-foreground)" marker-end="url(#arrow)"/>
  …
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="var(--muted-foreground)"/></marker></defs>
</svg>
\`\`\`

Chart (a fixed-height box; read theme colors from the page, since a canvas cannot use CSS variables):

\`\`\`html
<div style="position: relative; height: 240px"><canvas id="c"></canvas></div>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
<script>
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim()
  new Chart(document.getElementById('c'), {
    type: 'bar',
    data: { labels: ['Jan', 'Feb', 'Mar'], datasets: [{ data: [12, 19, 7], backgroundColor: css('--chart-1') }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false } },
      scales: { x: { ticks: { color: css('--muted-foreground') }, grid: { display: false } },
                y: { ticks: { color: css('--muted-foreground') }, grid: { color: css('--border') } } } },
  })
</script>
\`\`\`
`

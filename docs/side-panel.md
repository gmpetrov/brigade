# The panel beside a thread

An expanded thread has one panel on its right, made of tabs: what the thread has
open there, one shown at a time. It replaces the preview's globe and the
details panel that each took the place of the other.

## Tabs

- **Surfaces** (`components/side-tabs.tsx`, `SURFACES`): Preview, Browser,
  Device, Changes, Files, Terminal, Computer, Details. The + menu lists those
  that can work here, each with a letter that opens it while the menu is open
  (no bare-letter shortcut outside it). A surface that cannot work is never
  offered: Browser outside Brigade.app, Device on a cloud computer or without
  the `devices` flag, Changes with no code checked out, Terminal without the
  right to open one (`Thread.mayTerminal`), Computer on a member's machine.
- **Files** is the thread's folder on its computer as a tree (`CodeTree`, the one beside the
  code of a preview): folders load as they open, its filter finds files by name or, after
  `?`, lines; a file opens as a tab of its own. What the thread made is listed in Details.
- **Device** opens a tab per simulator or emulator, as t3code does: + opens a new
  one to pick its device in, named after it with its platform's mark while it runs
  (`components/platform-logos.tsx`). Each keeps its own view and stream while another
  shows (`DeviceTab` in `components/preview-panel.tsx`). A device that starts running,
  opened by the teammate or the member, comes in front in its own tab, else in a tab
  showing none yet, else in a new one (`sideOpenDevice`); one picked that another tab
  shows brings that tab in front instead (`deviceShown`). A new tab takes up a device the
  thread has open that no other tab shows. Closing a tab leaves its device running.
- **Files a thread names** (a design, an app, a file) open as tabs of their
  own. A Markdown file, the library's included, stays in its tab, in the same
  editor as the documents panel (`ThreadFilePanel` in `components/file-panel.tsx`);
  its row has Save while it has unsaved changes, and Open in Documents for what only
  that panel has (history, sharing, Ask). Other library files still open in the
  documents panel, in front of the tabs, which stay as they were behind it.
- **Remembered per thread, in this browser** (`lib/thread-side.ts`): the tabs,
  the one in front and whether the panel is open, under one localStorage key for
  the latest 200 threads. Tab rules are pure functions there, tested in
  `test/thread-side.test.ts`: a new tab opens after the one in front, closing
  the one in front brings the one before it. A tab dragged along the bar (past a
  few pixels, so a press stays a click), or moved with ⌥⇧←/→, takes its new
  place (`sideMove`).
- **One bar for every panel.** Each tab is the panel it was before tabs (the
  preview, the design canvas, the changes…), and `SideTabsSlot`
  (`components/side-panel.tsx`) makes the bar their first row. Inside it, a
  panel leaves out its own × and expand (`useInSideTabs`); the bar has them.
- **Kept whole, shown at once.** The panel is rendered by the dashboard, not
  the conversation (`components/kept-previews.tsx`): the preview, a design and
  an app as before, and the rest of the panel (`KeepSide`) for the latest six
  threads left. Every tab open stays in the page, hidden unless in front
  (`SideAway`), so going to another tab or thread and back shows it at once, as
  it was left: shells go on, browser pages stay where they were. Only the
  computer's screen, which streams, and a file other than the one in front,
  render again. A shell that ends while its thread is away closes its tab in
  what is remembered.
- **Showing it.** The round button at the thread's top right, or ⌥⌘B
  (Ctrl+Alt+B), shows or hides the panel; its dot says a preview or a device
  runs. The thread's title pill opens the Details tab, and closes the panel when
  Details is in front. With no tab open, the panel lists the surfaces.
- **⌘W in Brigade.app** closes the tab in front (or the document over it), never the
  window: the app's menu sends it to the page (`tabs.onClose` on the bridge). ⇧⌘W closes
  the window. In a web browser ⌘W stays the browser's.

## Terminal

- **One with the panel**: no box or bar of its own; its colours are read from the panel
  (`themeOf` in `components/terminal.tsx`) and follow a change of theme. The tab bar names
  it; small buttons in its corner split it, open another and close it.
- **Split**: a terminal tab holds up to four shells, side by side (⌘D) or stacked (⇧⌘D);
  closing its last closes the tab (`terminalSplit`, `terminalClosePane` in
  `lib/thread-side.ts`). A thread has eight shells at most, the API's cap.
- ⌘K clears it. The Option key stays Option, so accented and AZERTY characters type.

## Browser, in Brigade.app

The dashboard draws the tab, its toolbar and an empty area
(`components/browser-panel.tsx`); the app lays a real Chromium view over that
area (`apps/desktop/src/browser.ts`) through `window.brigadeDesktop.browser`.

- **Its own cookies**: one persistent session (`persist:brigade-browser`), never
  the dashboard's. "Clear browsing data" clears it, the sites' permissions and
  the recently used pages.
- **Placed by the page**: the dashboard sends the area's rectangle on each
  change and hides the view when the tab is not on screen. A menu or dialog of
  the dashboard over it would sit under the native view: meanwhile the view is
  a still picture of itself (`freeze`). Tooltips are left under it.
- **At most six live views**: the app lets the least recently shown go and says
  so (`discarded`); shown again, it loads its last address anew.
- **Links in a thread** open as a Browser tab in Brigade.app; ⌘-click, or in a
  web browser, they open in the computer's own browser as before.
- **To the composer**: an element picked in the page goes as a picked element
  (as from a preview), a screenshot as an attachment.

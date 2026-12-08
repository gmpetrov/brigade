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
- **Files a thread names** (a design, an app, a file) open as tabs of their
  own. Library Markdown documents stay in the documents panel, in front of the
  tabs, which stay as they were behind it.
- **Remembered per thread, in this browser** (`lib/thread-side.ts`): the tabs,
  the one in front and whether the panel is open, under one localStorage key for
  the latest 200 threads. Tab rules are pure functions there, tested in
  `test/thread-side.test.ts`: a new tab opens after the one in front, closing
  the one in front brings the one before it.
- **One bar for every panel.** Each tab is the panel it was before tabs (the
  preview, the design canvas, the changes…), and `SideTabsSlot`
  (`components/side-panel.tsx`) makes the bar their first row. Inside it, a
  panel leaves out its own × and expand (`useInSideTabs`); the bar has them.
- **Kept frames.** The preview, a design and an app stay rendered by the
  dashboard while hidden (`components/kept-previews.tsx`), so going to another
  tab or thread and back does not load them again. Terminals stay in the page
  while their thread shows (`TerminalsSurface`), each its own shell.
- **Showing it.** The round button at the thread's top right, or ⌥⌘B
  (Ctrl+Alt+B), shows or hides the panel; its dot says a preview or a device
  runs. The thread's title pill opens the Details tab, and closes the panel when
  Details is in front. With no tab open, the panel lists the surfaces.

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

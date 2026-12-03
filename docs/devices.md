# Mobile Device Simulators

Behind the `devices` feature flag (`packages/contracts/src/features.ts`, default `false`), a
teammate working in a thread on a member's local computer (Mac or PC) can discover, boot,
inspect and drive iOS Simulators and Android Emulators, while the member watches and controls
the live screen from any browser — including from another computer or a phone — inside the
thread's Preview panel.

## Phase 1 scope

- **Local computers only.** Simulators run on the member's own computer (`Computer.kind ===
'member_machine'`) and are accessible only to that computer's owner (`Computer.memberId`).
  On a cloud computer (`Computer.kind === 'cloud'`), `device_list` and `GET
/threads/:id/device/list` return an explicit notice pointing to Phase 2 (Expo Simulators).
  No native Android emulator runs on Boat in Phase 1.
- **Single transport: WebRTC everywhere.** Video streams over H.264 WebRTC directly from
  `expo-device-hub` (`serve-sim` on macOS for iOS, `serve-emu` for Android) to the browser.
  When the browser is on the same machine or LAN, ICE connects locally; across networks or
  from a phone over cellular, ICE relays through Cloudflare Realtime TURN when configured.
  Video frames never pass through `WorkspaceHub` or the API Worker.
- **Signaling and input over existing channels.** SDP offer/answer exchange runs over
  authenticated thread HTTP routes (`POST /threads/:id/device/webrtc/offer`, `close`);
  normalized touch, keyboard, rotate and hardware-button events flow over `WorkspaceHub`
  (`device.input.open`, `device.input.send`, `device.input.close`, `device.screen`,
  `device.input.closed`), keeping every WebSocket payload well under Cloudflare's 32 MiB
  message limit.

## Architecture & key decisions

### On-demand, lockfile-pinned toolchain (`apps/runner/devices/`)

`expo-device-hub` (with native `sharp` and `node-datachannel` addons) weighs ~38 MiB
unpacked, which would exceed the 24 MiB cap on the runner bundle (`apps/runner/scripts/bundle.sh`,
served as a Cloudflare Worker asset capped at 25 MiB).

Following `apps/runner/src/pi-package.ts`, the runner ships only `apps/runner/devices/package.json`
and `apps/runner/devices/pnpm-lock.yaml` pinning `expo-device-hub@0.26.1` and
`agent-device@0.21.41` with SHA-512 integrity hashes for every transitive dependency. On first
device use, `apps/runner/src/devices/toolchain.ts` installs into a content-addressed directory
beside the runner using `pnpm install --frozen-lockfile --prod --ignore-workspace --ignore-scripts`,
verifies the `.install-complete` sentinel and `serve-sim`'s Apache-2.0 `NOTICE` file, and reuses
the install across restarts.

### Licensing

- `expo-device-hub` and `agent-device`: MIT.
- `serve-sim` and `serve-emu` (vendored inside `expo-device-hub`): **Apache-2.0**. `serve-sim`'s
  `NOTICE` file (`vendor/serve-sim/NOTICE`) is verified at install time and preserved alongside
  the vendored `LICENSE` files; `serve-emu` does not ship an upstream `NOTICE` file.

### Android prerequisites

`LocalDeviceHost.platformAvailability()` offers Android only when the SDK has, besides Platform-Tools:

- the **Command-line Tools** (`cmdline-tools/latest/bin/avdmanager`): expo-device-hub lists AVDs with it, and
  without it every listing fails, so an emulator it boots never shows as online ("Failed while waiting for
  … to come online");
- an **Emulator** that takes `-camera-back imagefile:` (asked with `emulator -help-camera-back`, once per
  emulator revision): the hub passes it, and an older one (35.2.10) exits at once with code 1.

Otherwise Android is unavailable with the reason and the Android Studio setting that fixes it, its stopped
AVDs are not listed, and `device_open` refuses to boot one with that reason.

### TURN credentials (`apps/api/src/devices-turn.ts`)

- Cloudflare Realtime TURN secrets (`CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN`)
  live strictly on the API Worker as secrets and are never written to or stored on the runner.
- When unset (Phase 1 development / STUN-only mode), the API returns Cloudflare's public STUN
  server (`stun:stun.cloudflare.com:3478`).
- When set, the API mints short-lived (4-hour TTL) ICE credentials per session via
  `POST https://rtc.live.cloudflare.com/v1/turn/keys/{keyId}/credentials/generate-ice-servers`
  and passes the short-lived `--turn-url` / `--turn-username` / `--turn-credential` values to
  `LocalDeviceHost`. Because `expo-device-hub` takes TURN flags at process start and each peer
  authenticates to TURN independently, `LocalDeviceHost` keeps the hub running across multiple
  viewers and restarts it only when idle and either upgrading from STUN-only or approaching
  credential expiry (simulators themselves remain booted). It remembers the last viewer's TURN
  credentials in memory and starts a hub with them when a call without TURN starts it (the
  agent's `device_open`, an input channel), so the next offer does not restart it. The dashboard
  opens its input channel only once its first offer is answered, so that offer starts the hub
  with TURN rather than restarting one started without it (which cut the input channel with
  "Server stopping"). The browser sends its offer as soon as it holds a relay candidate (with
  TURN) or a server-reflexive one (STUN only), rather than waiting for ICE gathering to
  complete, which often took the full 2–4 s wait.

### Per-session `agent-device` launcher (`apps/runner/src/devices/agent-shim.ts`)

When a teammate calls `device_open`, `DeviceManager` writes a `0600` per-session config pointing
at the local `agent-device` HTTP daemon and an executable launcher script pre-bound to
`--config`, `--session`, `--platform`, and `--udid` / `--serial`. The launcher strips ambient
`AGENT_DEVICE_*` variables and blocks daemon/session/host management subcommands (`connect`,
`disconnect`, `auth`, `daemon`, `device`) so the teammate interacts only with the thread's
bound device. Launchers are removed when the device closes and pruned on runner startup.

### macOS sleep lock & orphan cleanup

- `apps/runner/src/devices/caffeinate.ts` holds a reference-counted `caffeinate -di` process on
  macOS while at least one device session is active in any thread, so the Mac stays awake while
  the member watches its iOS Simulator from another computer or a phone. The lock is released
  as soon as the last device closes.
- PIDs for `expo-device-hub`, `agent-device` daemon, and `caffeinate` are persisted under
  `<state>/devices/`. On runner startup (`DeviceManager.reapOrphans()`), after verifying each
  recorded PID's command matches Brigade's helper, any stale `brigade-*` sessions on the old
  daemon are closed cleanly over its RPC before stopping the daemon and stale helpers (external
  `xcodebuild` processes are never swept by command line). On graceful shutdown or runner
  auto-update (`updater.handOver`), `DeviceManager.stopAll()` stops helpers and `caffeinate`
  while leaving simulators booted.
- The devices open in each thread are kept in `<state>/devices/open.json`, written on each open
  and close. On startup, `DeviceManager.start()` reaps orphans, then restores them: a device still
  booted is open again in its thread (its sleep lock taken again, the dashboard's stream
  reconnects), one shut down meanwhile is reported `stopped`. Calls that ask whether a device is
  open wait for this, so a stream reconnecting right after an update is not refused. The agent's
  launcher is not rebound: the teammate calls `device_open` again, which attaches to the booted
  device. A device is restored only when the same id, platform and name are booted (an emulator
  named by its serial is not: the next one on that serial could not be told apart). A restored
  device of a thread the API deleted meanwhile (410 from `/runner/folders/<thread>/-`, asked again
  while offline) closes; one no viewer's offer nor `device_open` takes up within 15 minutes
  closes too, so a thread moved or deleted unseen keeps no device or sleep lock for good.
- The Device view stays connected while its thread is hidden (`components/kept-previews.tsx`
  keeps the panel mounted, as for web previews), so coming back to the thread finds it live.

## Agent tools (`apps/runner/src/harness/tools.ts`)

Registered only when `ThreadSpec.devices` is true (deferred under the `devices` namespace on
Codex):

| Tool                | Purpose                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device_list`       | Lists available iOS Simulators and Android Emulators/devices, platform readiness, and devices currently open in the thread. Returns the Phase 2 notice on cloud computers.                                                            |
| `device_open`       | Boots/attaches a device, emits `device.changed` (auto-opening the Device view in the thread's Preview panel), and returns a pre-bound `agent-device` launcher path plus quick-start commands.                                         |
| `device_screenshot` | Captures a PNG screenshot directly to `<workDir>/images/device-*.png` (never over WebSocket) and returns its path and dimensions. Falls back to `xcrun simctl io screenshot` on Xcode 26+ if the hub screenshot endpoint returns 500. |
| `device_close`      | Closes the thread's device session, removes its launcher, releases the sleep lock, and optionally shuts down the simulator (`shutdown: true`).                                                                                        |

## Dashboard UI (`apps/web/components/device-view.tsx`, `preview-panel.tsx`)

- Lives inside the existing Preview side panel behind a compact **Web | Device** switch — no
  extra button is added to the thread header.
- Auto-opens switched to **Device** when a teammate opens a device (`device.changed` →
  `starting` / `running`).
- Clean 2D viewport with letterbox-aware normalized pointer/touch capture, desktop keyboard and
  paste forwarding, mobile/tablet on-screen keyboard toggle, Home, Back (Android), Rotate,
  PNG Screenshot download, Close (keep simulator running) and Shut down controls.

## Protocol & endpoints

- `PROTOCOL_VERSION = 59` (`DEVICE_PROTOCOL = 59`).
- Thread HTTP routes (`apps/api/src/routes/threads.ts`, all gated by `requireFeature(..., 'devices')`
  and local computer ownership):
  - `GET /threads/:id/device/list`
  - `GET /threads/:id/device/ice`
  - `POST /threads/:id/device/open`
  - `POST /threads/:id/device/close`
  - `POST /threads/:id/device/webrtc/offer`
  - `POST /threads/:id/device/webrtc/close`
  - `POST /threads/:id/device/screenshot` (returns `image/png`)
- WebSocket messages (`packages/contracts/src/{api,runner}.ts`):
  - Browser ↔ API: `device.input.open`, `device.input.send`, `device.input.close`,
    `device.peer.heartbeat` (sent every ~30 s while a WebRTC viewer is connected; viewers silent
    for 90 s are pruned, closed on the hub via `/webrtc/close`, and notified via
    `device.peer.expired` so the browser reconnects cleanly with a fresh peer session and TURN
    credentials can renew without interrupting active viewers), `device.screen`,
    `device.input.closed`, `device.peer.expired`.
  - API ↔ Runner: `device.list`, `device.open`, `device.close`, `device.screenshot`,
    `device.webrtc.offer`, `device.webrtc.close`, `device.input.open/send/close`,
    `device.peer.heartbeat`, and their matching `*.result` / `device.webrtc.answer` /
    `device.screen` / `device.input.closed` / `device.peer.expired`.
- Thread event: `device.changed` (`packages/contracts/src/events.ts`, included in
  `apps/api/src/thread-history.ts` context).

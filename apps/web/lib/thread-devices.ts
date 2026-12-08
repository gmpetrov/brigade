// The devices a thread runs, from its `device.changed` events (docs/devices.md).
import type { DeviceInfo, SequencedEvent } from '@brigade/contracts'

export type ThreadDevice = DeviceInfo & { teammateId?: string }

/**
 * An Android emulator's AVD name (`Pixel_9_Pro`): what it is listed and starts under, while it runs
 * under a serial (`emulator-5554`) that may change from one boot to the next. AVD names are unique
 * on a computer. None for a simulator (its id stays), a phone, or an emulator the hub could name
 * only by its serial.
 */
export function deviceAvd(
  device: Pick<DeviceInfo, 'platform' | 'name' | 'physical'>,
): string | undefined {
  if (device.platform !== 'android' || device.physical) return undefined
  return /^emulator-\d+$/.test(device.name) ? undefined : device.name
}

/**
 * Which launch of a device it is, for a launch to bring its tab in front once: its id and, for an
 * emulator, its AVD, since another emulator may come up on a serial one had (both can arrive in
 * one batch of events, after a reconnect, with the serial live all along).
 */
export const deviceLaunchKey = (device: ThreadDevice) =>
  `${device.deviceId}\n${deviceAvd(device) ?? ''}`

/**
 * Each device the thread's `device.changed` events name, as the latest of them reports it. An
 * Android emulator that came up under its serial (or stopped while starting) replaces the one
 * starting under its AVD name, which no event would ever end: it would stay "starting".
 */
export function threadDevices(events: SequencedEvent[]): Map<string, ThreadDevice> {
  const devices = new Map<string, ThreadDevice>()
  for (const e of events) {
    if (e.event.type !== 'device.changed') continue
    const { at: _at, type: _type, ...device } = e.event
    const avd = deviceAvd(device)
    if (avd && device.status !== 'starting') {
      for (const [id, other] of devices) {
        if (id !== device.deviceId && other.status === 'starting' && deviceAvd(other) === avd)
          devices.delete(id)
      }
    }
    devices.set(device.deviceId, device)
  }
  return devices
}

/**
 * Whether a device view drops the device it opened itself (its open's answer, shown until the
 * thread's events name it): its tab stopped showing that device (another emulator took its
 * serial, its tab was given another device), so its controls would act on whatever now runs
 * there under that id.
 */
export const openedDeviceGone = (
  shownBefore: string | undefined,
  shown: string | undefined,
  opened: string | undefined,
) => shownBefore !== undefined && shown !== shownBefore && opened === shownBefore

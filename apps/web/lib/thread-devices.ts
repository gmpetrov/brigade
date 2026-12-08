// The devices a thread runs, from its `device.changed` events (docs/devices.md).
import type { DeviceInfo, SequencedEvent } from '@brigade/contracts'

export type ThreadDevice = DeviceInfo & {
  teammateId?: string
  /**
   * The id it was starting under, when it came up under another: a stopped Android emulator is
   * listed, and starts, by its AVD name (`Pixel_9_Pro`), and runs by its serial (`emulator-5554`).
   */
  startedAs?: string
}

/**
 * Each device the thread's `device.changed` events name, as the latest of them reports it. An
 * Android emulator that came up under its serial replaces the one starting under its AVD name
 * (same name: AVD names are unique), which no event would ever end: it would stay "starting",
 * in a tab of its own beside the running one.
 */
export function threadDevices(events: SequencedEvent[]): Map<string, ThreadDevice> {
  const devices = new Map<string, ThreadDevice>()
  for (const e of events) {
    if (e.event.type !== 'device.changed') continue
    const { at: _at, type: _type, ...device } = e.event
    const next: ThreadDevice = device
    if (device.platform === 'android' && device.status !== 'starting') {
      for (const [id, other] of devices) {
        if (
          id !== device.deviceId &&
          other.platform === 'android' &&
          other.status === 'starting' &&
          other.name === device.name
        ) {
          devices.delete(id)
          next.startedAs = id
        }
      }
    }
    devices.set(device.deviceId, next)
  }
  return devices
}

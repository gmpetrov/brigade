/**
 * Where this page is open: Brigade.app runs teammates on a Mac or a Windows PC (from the release
 * that does there: windows-app.ts), the runner alone on Linux. A Chromebook says X11 like Linux,
 * but its own terminal (crosh) runs no command: the runner goes in its Linux development
 * environment, which it shows how to turn on.
 */
export type Device = 'mac' | 'linux' | 'chromeos' | 'windows' | 'phone' | 'other'

export function detectDevice(ua: string): Device {
  // A phone or tablet runs no teammates: onboarding offers to finish on a computer.
  if (/iPhone|iPad|Android/.test(ua)) return 'phone'
  if (/Mac/.test(ua)) return 'mac'
  if (/Windows/.test(ua)) return 'windows'
  if (/CrOS/.test(ua)) return 'chromeos'
  if (/Linux|X11/.test(ua)) return 'linux'
  return 'other'
}

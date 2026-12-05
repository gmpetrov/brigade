import type { DevicePlatform } from '@brigade/contracts'

/** "iOS 27.0", not "iOS iOS 27.0": simctl's runtime names already start with the platform. */
export function deviceOsLabel(platform: string, version?: string | null) {
  const name = platform === 'ios' ? 'iOS' : 'Android'
  const v = version?.trim()
  if (!v) return name
  return v.toLowerCase().startsWith(name.toLowerCase()) ? v : `${name} ${v}`
}

/**
 * Human-readable device name: Android AVDs use underscores ("Pixel_9_Pro" → "Pixel 9 Pro"),
 * while iOS Simulator names are kept as-is ("iPhone 17 Pro").
 */
export function deviceDisplayName(name: string) {
  return name.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim() || name
}

export type DeviceHardwareKind = 'iphone' | 'ipad' | 'android-phone' | 'android-tablet'

export type DeviceFrameSpec = {
  kind: DeviceHardwareKind
  /** Default portrait width / height ratio before the video reports its own dimensions. */
  defaultAspect: number
  /** Screen corner radius as a fraction of the screen's shorter edge (0 for rectangular screens). */
  screenRadiusRatio: number
  /** Total bezel thickness (outer metal shell + inner dark glass) as a fraction of the short edge. */
  bezelRatio: number
  /** Side hardware button layout. */
  buttons: 'ios-phone' | 'android-phone' | 'tablet'
}

const HOME_BUTTON_IPHONE = /\biphone\s*(?:se|[4-8]\b)/i
const TABLET_NAME = /\b(?:ipad|tablet|fold.*unfolded)\b/i

/** Hardware proportions and corner curvature for a simulator/emulator frame. */
export function deviceFrameSpec(name: string, platform: DevicePlatform): DeviceFrameSpec {
  const clean = deviceDisplayName(name)
  const tablet = TABLET_NAME.test(clean)
  if (platform === 'ios') {
    if (tablet) {
      return {
        kind: 'ipad',
        defaultAspect: 3 / 4,
        screenRadiusRatio: 0.036,
        bezelRatio: 0.032,
        buttons: 'tablet',
      }
    }
    const homeButton = HOME_BUTTON_IPHONE.test(clean)
    return {
      kind: 'iphone',
      defaultAspect: homeButton ? 9 / 16 : 9 / 19.5,
      screenRadiusRatio: homeButton ? 0 : 0.132,
      bezelRatio: homeButton ? 0.045 : 0.038,
      buttons: 'ios-phone',
    }
  }
  if (tablet) {
    return {
      kind: 'android-tablet',
      defaultAspect: 10 / 16,
      screenRadiusRatio: 0.035,
      bezelRatio: 0.03,
      buttons: 'tablet',
    }
  }
  return {
    kind: 'android-phone',
    defaultAspect: 9 / 20,
    screenRadiusRatio: 0.118,
    bezelRatio: 0.036,
    buttons: 'android-phone',
  }
}

export type FittedDeviceFrame = {
  /** Exact rendered screen dimensions in CSS px, matching the video aspect with zero letterboxing. */
  screenWidth: number
  screenHeight: number
  /** Concentric inner screen corner radius in px. */
  screenRadius: number
  /** Outer metal rim thickness in px (0 when frameless). */
  shellPadding: number
  /** Inner dark glass rim thickness in px (0 when frameless). */
  glassPadding: number
  /** Outer hardware chassis corner radius in px (exact concentric sum). */
  outerRadius: number
  /** True when the displayed screen is wider than tall. */
  landscape: boolean
}

/**
 * Fits a device screen and its optional hardware bezel inside an available stage rectangle so the
 * live video fills its rounded screen box without letterboxing or black corner triangles.
 */
export function fitDeviceFrame({
  stageWidth,
  stageHeight,
  videoWidth,
  videoHeight,
  spec,
  framed,
}: {
  stageWidth: number
  stageHeight: number
  videoWidth: number
  videoHeight: number
  spec: DeviceFrameSpec
  framed: boolean
}): FittedDeviceFrame {
  const aspect = videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : spec.defaultAspect
  const landscape = aspect > 1.05

  // Initial pass to estimate short edge and proportional bezel thickness.
  const maxW = Math.max(80, stageWidth)
  const maxH = Math.max(80, stageHeight)
  const fitSize = (w: number, h: number) => {
    if (w / h > aspect) {
      const sh = h
      return { sw: sh * aspect, sh }
    }
    const sw = w
    return { sw, sh: sw / aspect }
  }

  let { sw, sh } = fitSize(maxW, maxH)
  let shellPadding = 0
  let glassPadding = 0

  if (framed) {
    const estShort = Math.min(sw, sh)
    const totalBezel = Math.round(Math.min(18, Math.max(7, estShort * spec.bezelRatio)))
    // Re-fit screen after reserving bezel thickness on both sides.
    const fitted = fitSize(Math.max(60, maxW - totalBezel * 2), Math.max(60, maxH - totalBezel * 2))
    sw = fitted.sw
    sh = fitted.sh
    const shortEdge = Math.min(sw, sh)
    const bezel = Math.round(Math.min(18, Math.max(7, shortEdge * spec.bezelRatio)))
    shellPadding = Math.max(3, Math.round(bezel * 0.48))
    glassPadding = Math.max(3, bezel - shellPadding)
  }

  const screenWidth = Math.max(60, Math.round(sw))
  const screenHeight = Math.max(60, Math.round(sh))
  const shortEdge = Math.min(screenWidth, screenHeight)
  const screenRadius =
    spec.screenRadiusRatio > 0 ? Math.round(shortEdge * spec.screenRadiusRatio) : 0
  const outerRadius = framed ? screenRadius + shellPadding + glassPadding : screenRadius

  return {
    screenWidth,
    screenHeight,
    screenRadius,
    shellPadding,
    glassPadding,
    outerRadius,
    landscape,
  }
}

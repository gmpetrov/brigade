'use client'
// Realistic hardware bezel around a mobile device stream or its connecting placeholder.
// Sizes the inner screen to the exact aspect ratio of the simulator video (or device default
// while connecting) with a concentric corner radius matched to the hardware so the rounded
// OS screen fits cleanly without black corner triangles.
import type { DevicePlatform } from '@brigade/contracts'
import { type ReactNode } from 'react'
import { deviceFrameSpec, fitDeviceFrame } from '@/lib/device-label'
import { cn } from '@/lib/utils'

export function DeviceFrame({
  name,
  platform,
  stageWidth,
  stageHeight,
  videoWidth,
  videoHeight,
  framed,
  children,
}: {
  name: string
  platform: DevicePlatform
  stageWidth: number
  stageHeight: number
  videoWidth: number
  videoHeight: number
  framed: boolean
  children: ReactNode
}) {
  const spec = deviceFrameSpec(name, platform)
  const fit = fitDeviceFrame({
    stageWidth,
    stageHeight,
    videoWidth,
    videoHeight,
    spec,
    framed,
  })
  const innerGlassRadius = fit.screenRadius + fit.glassPadding
  const btnThickness = Math.max(2.5, Math.min(3.5, Math.round(fit.shellPadding * 0.55)))

  return (
    <div
      className="relative shrink-0 select-none"
      style={{
        width: fit.screenWidth + (fit.shellPadding + fit.glassPadding) * 2,
        height: fit.screenHeight + (fit.shellPadding + fit.glassPadding) * 2,
      }}
    >
      {/* Physical hardware buttons along the chassis edge */}
      {framed && spec.buttons === 'ios-phone' && !fit.landscape && (
        <>
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-l-sm"
            style={{ left: -btnThickness, top: '16.5%', width: btnThickness, height: '4.2%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-l-sm"
            style={{ left: -btnThickness, top: '23%', width: btnThickness, height: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-l-sm"
            style={{ left: -btnThickness, top: '32%', width: btnThickness, height: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-r-sm"
            style={{ right: -btnThickness, top: '26%', width: btnThickness, height: '11.5%' }}
          />
        </>
      )}
      {framed && spec.buttons === 'ios-phone' && fit.landscape && (
        <>
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-t-sm"
            style={{ top: -btnThickness, left: '16.5%', height: btnThickness, width: '4.2%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-t-sm"
            style={{ top: -btnThickness, left: '23%', height: btnThickness, width: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-t-sm"
            style={{ top: -btnThickness, left: '32%', height: btnThickness, width: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-b-sm"
            style={{ bottom: -btnThickness, left: '26%', height: btnThickness, width: '11.5%' }}
          />
        </>
      )}
      {framed && spec.buttons === 'android-phone' && !fit.landscape && (
        <>
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-r-sm"
            style={{ right: -btnThickness, top: '24%', width: btnThickness, height: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-r-sm"
            style={{ right: -btnThickness, top: '34%', width: btnThickness, height: '12.5%' }}
          />
        </>
      )}
      {framed && spec.buttons === 'android-phone' && fit.landscape && (
        <>
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-b-sm"
            style={{ bottom: -btnThickness, left: '24%', height: btnThickness, width: '7.5%' }}
          />
          <span
            aria-hidden
            className="device-hw-btn absolute rounded-b-sm"
            style={{ bottom: -btnThickness, left: '34%', height: btnThickness, width: '12.5%' }}
          />
        </>
      )}

      {/* Outer titanium / graphite chassis shell */}
      <div
        className={cn(
          'size-full transition-[box-shadow] duration-200',
          framed
            ? spec.kind === 'iphone' || spec.kind === 'ipad'
              ? 'device-shell-ios'
              : 'device-shell-android'
            : 'shadow-md ring-1 ring-border',
        )}
        style={{
          padding: fit.shellPadding,
          borderRadius: fit.outerRadius,
        }}
      >
        {/* Inner black glass bezel */}
        <div
          className={cn('size-full overflow-hidden', framed && 'bg-[#08090c]')}
          style={{
            padding: fit.glassPadding,
            borderRadius: innerGlassRadius,
          }}
        >
          {/* Active display surface — exact rounded clip matching the OS screen */}
          <div
            className="relative size-full overflow-hidden bg-black"
            style={{ borderRadius: fit.screenRadius }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}

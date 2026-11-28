import { AuthLink } from '@/components/landing/auth-link'
import { c, Icon, SIGN_UP } from '@/components/landing/parts'
import { SitePage } from '@/components/home/site-page'
import { LinuxToy } from '@/components/linux/linux-toy'
import s from '@/components/linux/linux.module.css'
import { pageMetadata } from '@/lib/page-metadata'

// A real Linux kernel in the visitor's tab, to break (components/linux/linux-toy.tsx), and how
// an AI teammate made the page. Its kernel is unkernel's (GPL-2.0), shipped as the unkernel
// npm package: the source link below is the release this page pins in package.json.

export const dynamic = 'force-static'
export const revalidate = false

const title = 'A real Linux in your browser tab. Try to break it. · Brigade'
const description =
  'A real Linux kernel boots right in this tab. Run rm -rf / and see how long it lasts. Built by an AI teammate on Brigade.'

// Its own link preview, for the posts that share it: the terminal after `rm -rf /`.
const image = {
  url: '/linux/og.png',
  width: 1200,
  height: 630,
  alt: 'A real Linux in your tab. Try to break it.',
}
const base = pageMetadata('/linux', title, description)
export const metadata = {
  ...base,
  openGraph: { ...base.openGraph, images: [image] },
  twitter: { ...base.twitter, images: [image] },
}

const UNKERNEL = 'https://github.com/pithings/unkernel'
// The commit of the unkernel release in package.json (0.2.0-261127-3b71fa5).
const UNKERNEL_SOURCE = `${UNKERNEL}/tree/3b71fa5`

export default function Linux() {
  return (
    <SitePage className="vs">
      <div className={c('wrap')}>
        <header className={`${c('vs-hero')} ${s.hero}`}>
          <p className={c('vs-eyebrow')}>
            <span className={c('vs-chip')}>Made by an AI teammate</span>
          </p>
          <h1>A real Linux in your tab. Try to break it.</h1>
          <p className={c('lead vs-answer')}>
            This is the <strong>Linux kernel</strong>, compiled to WebAssembly, booting in your
            browser. No server, no virtual machine somewhere else: it runs here, and dies here. Type{' '}
            <code>rm -rf /</code> and see how long it lasts.
          </p>
        </header>

        <LinuxToy />

        <section className={s.made} aria-labelledby="made-title">
          <div>
            <h2 id="made-title">Built by an AI teammate, in one thread</h2>
            <p>
              Riley, an AI teammate on Brigade, built this page. Asked for a demo people would
              share, it read unkernel’s code, booted it in Node, broke it a few times, wrote this
              page and opened the pull request. A person tried it in a preview and merged it.
            </p>
            <AuthLink className={`${c('btn pri lg')} ${s.cta}`} href={SIGN_UP}>
              Get your AI team
              <Icon name="arrow" />
            </AuthLink>
          </div>
          <div>
            <h2>How Linux runs in a tab</h2>
            <p>
              It runs on <a href={UNKERNEL}>unkernel</a>, by Pooya Parsa: Linux 7.3 built for
              WebAssembly, with a software CPU that runs ordinary 64-bit Arm programs. This page
              boots its base system (busybox) with 256 MB of memory, no network and no disk, so
              every reload is a fresh machine. The kernel is GPL-2.0;{' '}
              <a href={UNKERNEL_SOURCE}>here is its source</a>.
            </p>
          </div>
        </section>
      </div>
    </SitePage>
  )
}

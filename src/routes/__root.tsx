import { HeadContent, Outlet, Scripts, createRootRoute } from '@tanstack/react-router'
import { branding } from '../branding'
import { fontLinks } from '../base/font-head'
import { pageStyle } from '../base/page-style'
import { introCss, introGuardScript } from '../base/hydration/intro-guard'
import { identity, installationAccentCss } from '../identity'

// Hydration units (src/base/hydration/README.md): every page section and any
// root chrome sits in a HydrationUnit. Never set shellComponent, wrapInSuspense
// or pendingComponent on this root route.
export const Route = createRootRoute({
  head: () => ({ meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: identity.deployment }] }),
  notFoundComponent: () => <h1>Not found</h1>,
  component: () => <html lang="en"><head>
    {fontLinks.map(link => <link key={link.href} {...link} />)}
    <link rel="icon" href="/favicon.ico" sizes="32x32" />
    <link rel="icon" type="image/svg+xml" href="/brand/favicon-32.svg" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    {/* MOBILE-001: the app installs from a phone browser as a PWA (public/manifest.webmanifest). */}
    <link rel="manifest" href="/manifest.webmanifest" />
    <meta name="theme-color" content={identity.accentColor} />
    <link rel="stylesheet" href="/rer-theme.css" />
    <HeadContent />
    <script dangerouslySetInnerHTML={{ __html: introGuardScript }} />
    <style>{introCss}</style>
    <style>{pageStyle}</style>
    {installationAccentCss && <style>{installationAccentCss}</style>}
  </head><body><Outlet /><Scripts /></body></html>,
})

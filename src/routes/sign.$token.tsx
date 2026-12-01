import { identity } from '../identity'
import { createFileRoute } from '@tanstack/react-router'
import { pdfModulePreload, startPdfWorkerEarly } from '../ui/pdf-viewer'
import { appStyles } from '../ui/styles'
import { SignerApp } from '../ui/signer-app'
export const Route = createFileRoute('/sign/$token')({
  head: ({ params }) => ({
    meta: [{ title: `${identity.deployment} · Sign document` }, { name: 'referrer', content: 'no-referrer' }],
    links: [...appStyles, pdfModulePreload, { rel: 'preload', as: 'fetch', crossOrigin: 'anonymous', href: `/api/sign/${encodeURIComponent(params.token)}` }],
    scripts: [{ children: startPdfWorkerEarly }],
  }),
  component: () => { const { token } = Route.useParams(); return <SignerApp token={token} /> },
})

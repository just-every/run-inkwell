import { identity } from '../identity'
import { createFileRoute } from '@tanstack/react-router'
import { appStyles } from '../ui/styles'
import { SignerApp } from '../ui/signer-app'
export const Route = createFileRoute('/sign/$token')({
  head: () => ({ meta: [{ title: `${identity.deployment} · Sign document` }, { name: 'referrer', content: 'no-referrer' }], links: appStyles }),
  component: () => { const { token } = Route.useParams(); return <SignerApp token={token} /> },
})

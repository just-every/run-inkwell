import { identity } from '../identity'
import { createFileRoute } from '@tanstack/react-router'
import { appStyles } from '../ui/styles'
import { OperatorApp } from '../ui/operator-app'
export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: identity.deployment }], links: appStyles }),
  component: OperatorApp,
})

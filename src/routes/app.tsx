import branding from '../branding.json'
import { createFileRoute } from '@tanstack/react-router'
import { appStyles } from '../ui/styles'
import { OperatorApp } from '../ui/operator-app'
export const Route = createFileRoute('/app')({
  head: () => ({ meta: [{ title: branding.name }], links: appStyles }),
  component: OperatorApp,
})

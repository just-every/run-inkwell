import test from 'node:test'
import { agreementResourcesJourney } from './agent-door-journey.mjs'
import { harness } from './harness.mjs'

test('BASE-AGENT-003: MCP challenges anonymous discovery, lists declared tools, and enforces native agreement access and read budgets', () => agreementResourcesJourney(harness))

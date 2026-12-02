import test from 'node:test'
import { agreementResourcesJourney } from './agent-door-journey.mjs'
import { harness } from './harness.mjs'

test('BASE-AGENT-003: agreement resource links follow native access and read budgets', () => agreementResourcesJourney(harness))

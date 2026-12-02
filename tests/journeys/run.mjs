// CI groups balance browser work within the existing job deadline; ordinary verification runs every journey.
import { spawnSync } from 'node:child_process'
export const journeyGroups = [[
 "tests/journeys/signing-mobile.mjs",
 "tests/journeys/correct-envelope.mjs",
 "tests/journeys/in-person.mjs",
 "tests/journeys/routing.mjs",
 "tests/journeys/healthcare.mjs",
 "tests/journeys/forms.mjs",
 "tests/journeys/two-factor.mjs",
 "tests/journeys/embedding.mjs",
 "tests/journeys/payments.mjs"
], [
 "tests/journeys/import-retention.mjs",
 "tests/journeys/onboarding-tasks.mjs",
 "tests/journeys/freeform.mjs",
 "tests/journeys/sms.mjs",
 "tests/journeys/chest.mjs",
 "tests/journeys/deal-draft.mjs",
 "tests/journeys/approved-revision.mjs",
 "tests/journeys/oauth.mjs",
 "tests/journeys/team-access.mjs"
], [
 "tests/journeys/accessible-signing.mjs",
 "tests/journeys/mobile-sending.mjs",
 "tests/journeys/hubspot.mjs",
 "tests/journeys/hubspot-bounce.mjs",
 "tests/journeys/template-release.mjs",
 "tests/journeys/provider-auth.mjs",
 "tests/journeys/word-upload.mjs",
 "tests/journeys/envelope-information.mjs"
], [
 "tests/journeys/envelope-detail.mjs",
 "tests/journeys/signer-assistant.mjs",
 "tests/journeys/field-placement.mjs",
 "tests/journeys/filing.mjs",
 "tests/journeys/signing-brands.mjs",
 "tests/journeys/member-transfer.mjs",
 "tests/journeys/sender-profiles.mjs",
 "tests/journeys/bulk-preview.mjs",
 "tests/journeys/inbound-agreements.mjs"
]]
if (import.meta.main) {
 const selector = process.env.INKWELL_JOURNEY_SHARD
 if (selector && !/^[1234]\/4$/.test(selector)) throw new Error('INKWELL_JOURNEY_SHARD must be a shard from 1 to 4 with a total of 4')
 const selected = selector ? journeyGroups[Number(selector[0]) - 1] : journeyGroups.flat()
 console.log(`Browser journeys ${selector ?? 'all'}: ${selected.join(', ')}`)
 for (const file of selected) {
  const result = spawnSync(process.execPath, [file], { stdio: 'inherit', env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
 }
}

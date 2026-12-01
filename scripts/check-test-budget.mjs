import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { verificationPlan } from './verify-app.mjs';
import { apiTestFiles } from '../tests/run-api.mjs';
import { journeyGroups } from '../tests/journeys/run.mjs';

// Load the API registrations without running test bodies or their fixtures.
// The API runner still uses the real node:test module in every test run.
const registrationModule = 'data:text/javascript,' + encodeURIComponent(`
 export let registered = 0;
 export function test() { registered++; }
 test.skip = test.todo = test.only = test;
 export { test as default, test as it };
 export function describe(...args) { args.at(-1)(); }
 export const before = () => {}, after = before, beforeEach = before, afterEach = before;
`);
const registrations = await import(registrationModule);
const hooks = registerHooks({
 resolve(specifier, context, nextResolve) {
  return nextResolve(specifier === 'node:test' ? registrationModule : specifier, context);
 },
});
try {
 for (const file of await apiTestFiles()) await import(pathToFileURL(file).href);
} finally {
 hooks.deregister();
}

const plan = await verificationPlan();
const shards = [...plan.push, ...plan.nightly];
const commands = [...new Set(shards.flatMap(shard => shard.commands))];
const standalone = commands.filter(command => command === 'pnpm run test:runtime' || command.startsWith('node tests/')).length;
const browser = journeyGroups.flat().length;
// The pinned rer verify adds hosted output, hydration, Agent Door and D1 size checks.
const rer = 4;
const total = registrations.registered + browser + standalone + rer;
const { cap, count } = JSON.parse(await readFile(new URL('../test-budget.json', import.meta.url), 'utf8'));
console.log(`Test budget: ${total}/${cap} (${registrations.registered} API, ${browser} browser, ${standalone} standalone, ${rer} rer)`);
if (!Number.isSafeInteger(cap) || cap < 1 || cap > 200 || total > cap) throw new Error('Test budget exceeded or cap invalid.');
if (count !== total) throw new Error(`Set count in test-budget.json to ${total}.`);

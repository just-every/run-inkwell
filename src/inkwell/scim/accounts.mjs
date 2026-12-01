import { displayName } from '../../modules/operator-auth/accounts/admin.mjs';
import { oaSessions } from '../../modules/operator-auth/accounts/oa.mjs';
import { emailAllowed } from '../../modules/operator-auth/accounts/roles.mjs';
import { writeOperatorStatus } from '../../modules/operator-auth/accounts/status.mjs';
import { AuthStore } from '../../modules/operator-auth/accounts/store.mjs';
import { configure } from '../../modules/operator-auth/config.mjs';
import { constantEqual, opaqueToken, validToken } from '../../modules/operator-auth/crypto.mjs';
import { deny } from '../../modules/operator-auth/errors.mjs';
import { requireOrigin, requirePost } from '../../modules/operator-auth/http.mjs';
import { normalizeEmail } from '../../modules/operator-auth/policy.mjs';
import { bindPolicyActor } from '../../modules/operator-auth/scheduled/fence.mjs';

const users = `FROM oa_scim_users u JOIN oa_operators o ON o.id=u.operator_id
  WHERE o.role='member' AND o.status IN ('active','inactive')`;
const columns = 'o.id, o.email, o.display_name AS displayName, o.status, o.version, o.created_at AS createdAt, u.external_id AS externalId';
const credentialFence = 'EXISTS(SELECT 1 FROM oa_scim_settings WHERE singleton=1 AND token_hash=?)';
const currentOwner = `SELECT o.id FROM oa_operators o LEFT JOIN oa_bootstrap b ON b.claim_id=o.id
  WHERE o.role='owner' AND o.status='active' ORDER BY b.claim_id IS NULL,o.created_at,o.id LIMIT 1`;

// One configured IdP per installation. Only SCIM-created accounts are managed
// here, and current native roles and versions are checked on every mutation.
export function scimAccounts({ db, config: input, requireStepUp }) {
  const config = configure(input), store = new AuthStore(db), clock = Date.now;
  const { authenticate, hash } = oaSessions({ config, store, clock });
  async function owner(request) {
    if (request.headers.has('authorization')) deny('owner_required', 403);
    const actor = await authenticate(request);
    if (!actor) deny('unauthenticated', 401);
    const primary = await store.first(currentOwner);
    if (primary?.id !== actor.operator.id) deny('owner_required', 403);
    return actor;
  }

  async function credential(request) {
    requireOrigin(request, config);
    const authorization = request.headers.get('authorization') ?? '';
    const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
    if (!validToken(token)) deny('invalid_credential', 401);
    const digest = await hash('scim', token);
    const row = await store.first('SELECT token_hash AS digest FROM oa_scim_settings WHERE singleton=1');
    if (!constantEqual(digest, row?.digest)) deny('invalid_credential', 401);
    return digest;
  }

  async function find(digest, id) {
    const row = await store.first(`SELECT ${columns} ${users} AND o.id=? AND ${credentialFence}`, [id, digest]);
    if (!row) deny('scim_user_not_found', 404);
    return row;
  }

  return {
    async settings(request) {
      await owner(request);
      const row = await store.first('SELECT token_hash IS NOT NULL AS enabled FROM oa_scim_settings WHERE singleton=1');
      return { enabled: !!row?.enabled };
    },
    async configure(request, enabled) {
      requirePost(request, config);
      const actor = await owner(request);
      await requireStepUp(request, 'credentials:mint');
      const token = enabled ? opaqueToken() : null;
      const digest = token ? await hash('scim', token) : null;
      const fence = store.actorFence(actor, clock());
      const saved = await store.first(`INSERT INTO oa_scim_settings(singleton,token_hash)
        SELECT 1,? WHERE ${fence.sql} AND ?=(${currentOwner})
        ON CONFLICT(singleton) DO UPDATE SET token_hash=excluded.token_hash RETURNING singleton`,
      [digest, ...fence.args, actor.operator.id]);
      if (!saved) deny('authority_changed', 409);
      return token;
    },
    credential,
    find,
    async list(digest, { filter, startIndex, count }) {
      let where = '';
      const args = [digest];
      if (filter) {
        where = filter.field === 'userName' ? ' AND o.email=?' : ' AND u.external_id=?';
        args.push(filter.field === 'userName' ? filter.value.trim().toLowerCase() : filter.value);
      }
      const scope = `${users} AND ${credentialFence}${where}`;
      const [total, rows] = await store.batch([
        [`SELECT COUNT(*) AS total ${scope}`, args],
        [`SELECT ${columns} ${scope} ORDER BY o.created_at,o.id LIMIT ? OFFSET ?`, [...args, count, startIndex - 1]],
      ]);
      return { total: total.results[0].total, users: rows.results };
    },
    async create(digest, input) {
      const email = normalizeEmail(input.userName);
      if (!emailAllowed(email, config.allowList)) deny('email_not_allowed', 403);
      const name = displayName(input.displayName ?? email.slice(0, 120));
      const id = crypto.randomUUID(), now = clock();
      const [inserted] = await store.batch([
        [`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
          SELECT ?,?,?,'member',?,? WHERE ${credentialFence}
            AND NOT EXISTS(SELECT 1 FROM oa_scim_users WHERE external_id=?)
          ON CONFLICT(email) DO NOTHING RETURNING id`,
        [id, email, name, input.active ? 'active' : 'inactive', now, digest, input.externalId]],
        [`INSERT INTO oa_scim_users(operator_id,external_id)
          SELECT id,? FROM oa_operators WHERE id=?`, [input.externalId, id]],
      ]);
      if (!inserted.results.length) deny('scim_user_conflict', 409);
      return { id, email, displayName: name, status: input.active ? 'active' : 'inactive', createdAt: now, externalId: input.externalId };
    },
    async setActive(digest, id, active) {
      const target = await find(digest, id);
      const status = active ? 'active' : 'inactive';
      if (target.status === status) return target;
      const actor = { operator: target };
      bindPolicyActor(actor, () => ({
        sql: `${credentialFence} AND role='member' AND EXISTS(SELECT 1 FROM oa_scim_users WHERE operator_id=?)`,
        args: [digest, id],
      }));
      // The native status trigger advances the account version atomically.
      // Every prior session and outstanding sign-in proof then fails its fence.
      await writeOperatorStatus(store, actor, target, status, clock());
      return { ...target, status };
    },
  };
}

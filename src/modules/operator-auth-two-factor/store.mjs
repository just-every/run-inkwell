import { deny } from '../operator-auth/errors.mjs';
import { emailDomain } from '../operator-auth/policy.mjs';

export function admittedFactorSql(session) {
  return `(${session}.kind='oidc' OR ${session}.second_factor IS NOT NULL OR
    (EXISTS(SELECT 1 FROM oa_two_factor_policy WHERE singleton=1 AND required=0) AND
     NOT EXISTS(SELECT 1 FROM oa_two_factor_members WHERE operator_id=${session}.operator_id)))`;
}

export function factorStore(store) {
  const witness = 'EXISTS(SELECT 1 FROM oa_sessions WHERE id=? AND token_hash=?)';
  const liveChallenge = 'EXISTS(SELECT 1 FROM oa_two_factor_challenges WHERE session_id=? AND id=? AND expires_at>?)';
  // The account's required-provider rule may have changed after the first factor.
  const provider = actor => actor.operator.role === 'owner'
    ? { sql: '1', args: [] }
    : { sql: 'NOT EXISTS(SELECT 1 FROM oa_domain_rules WHERE domain=?)', args: [emailDomain(actor.operator.email)] };

  return {
    state(actor, now) {
      return store.first(`SELECT p.required,s.second_factor AS secondFactor,s.factor_verified_at AS verifiedAt,m.method
        FROM oa_sessions s JOIN oa_two_factor_policy p ON p.singleton=1
        LEFT JOIN oa_two_factor_members m ON m.operator_id=s.operator_id
        WHERE s.id=? AND s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>?`, [actor.id, actor.hash, now]);
    },
    member(actor) {
      return store.first('SELECT method,credential,passkey_id AS passkeyId,counter FROM oa_two_factor_members WHERE operator_id=?', [actor.operator.id]);
    },
    async setPolicy(actor, required, now) {
      const fence = store.actorFence(actor, now);
      const row = await store.first(`UPDATE oa_two_factor_policy SET required=? WHERE singleton=1 AND ${fence.sql}
        AND EXISTS(SELECT 1 FROM oa_sessions s WHERE s.id=? AND ${admittedFactorSql('s')}) RETURNING required`,
        [Number(required), ...fence.args, actor.id]);
      if (!row) deny('unauthenticated', 401);
    },
    async start(actor, { id, operation, payload, expiresAt }, now) {
      const fence = store.actorFence(actor, now);
      const route = provider(actor);
      const rows = await store.batch([
        ['DELETE FROM oa_two_factor_challenges WHERE expires_at<=?', [now]],
        [`INSERT INTO oa_two_factor_challenges(session_id,id,operation,payload,expires_at)
          SELECT ?,?,?,?,? WHERE ${fence.sql} AND ${route.sql}
          ON CONFLICT(session_id) DO UPDATE SET id=excluded.id,operation=excluded.operation,payload=excluded.payload,expires_at=excluded.expires_at RETURNING id`,
        [actor.id, id, operation, payload, expiresAt, ...fence.args, ...route.args]],
      ]);
      if (!rows[1].results.length) deny('unauthenticated', 401);
    },
    challenge(actor, operation, now) {
      return store.first('SELECT id,payload FROM oa_two_factor_challenges WHERE session_id=? AND operation=? AND expires_at>?',
        [actor.id, operation, now]);
    },
    async finish({ actor, challenge, now, newHash, method, enrollment, member, counter, recoveryHash }) {
      const operator = actor.operator.id;
      const fence = store.actorFence(actor, now);
      const route = provider(actor);
      const predicates = [fence.sql, route.sql];
      const args = [...fence.args, ...route.args];
      const writes = [];
      const witnessed = [actor.id, newHash];
      if (challenge) {
        predicates.push(liveChallenge);
        args.push(actor.id, challenge.id, now);
      }
      if (enrollment) {
        predicates.push('NOT EXISTS(SELECT 1 FROM oa_two_factor_members WHERE operator_id=?)');
        args.push(operator);
        if (enrollment.passkeyId) {
          predicates.push('NOT EXISTS(SELECT 1 FROM oa_two_factor_members WHERE passkey_id=?)');
          args.push(enrollment.passkeyId);
        }
        writes.push([`INSERT INTO oa_two_factor_members(operator_id,method,credential,passkey_id,counter)
          SELECT ?,?,?,?,? WHERE ${witness}`, [operator, method, enrollment.credential, enrollment.passkeyId ?? null, counter, ...witnessed]]);
        for (const hash of enrollment.recoveryHashes) {
          writes.push([`INSERT INTO oa_two_factor_recovery(operator_id,code_hash) SELECT ?,? WHERE ${witness}`, [operator, hash, ...witnessed]]);
        }
      } else if (recoveryHash) {
        predicates.push('EXISTS(SELECT 1 FROM oa_two_factor_recovery WHERE operator_id=? AND code_hash=? AND used_at IS NULL)');
        args.push(operator, recoveryHash);
        writes.push([`UPDATE oa_two_factor_recovery SET used_at=? WHERE operator_id=? AND code_hash=? AND ${witness}`,
          [now, operator, recoveryHash, ...witnessed]]);
      } else {
        predicates.push('EXISTS(SELECT 1 FROM oa_two_factor_members WHERE operator_id=? AND method=? AND counter=?)');
        args.push(operator, method, member.counter);
        writes.push([`UPDATE oa_two_factor_members SET counter=? WHERE operator_id=? AND ${witness}`, [counter, operator, ...witnessed]]);
      }
      // Change the bearer cookie atomically with consuming the proof. All
      // dependent writes require the new token hash, unique to this attempt.
      const [changed] = await store.batch([
        [`UPDATE oa_sessions SET token_hash=?,second_factor=?,factor_verified_at=? WHERE id=? AND second_factor IS NULL
          AND ${predicates.join(' AND ')} RETURNING id`, [newHash, method, now, actor.id, ...args]],
        ...writes,
        [`DELETE FROM oa_two_factor_challenges WHERE session_id=? AND ${witness}`, [actor.id, ...witnessed]],
      ]);
      if (!changed.results.length) deny(recoveryHash ? 'invalid_factor' : 'factor_changed');
    },
  };
}

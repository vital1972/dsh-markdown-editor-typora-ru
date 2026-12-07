import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const failure = message => ({ ok: false, error: { code: 'MP_ANSWER_UNAVAILABLE', message } });

export function createAnswerWriter({ directory, resolve, read, group, apply }) {
  const active = new Set();
  return async (key, write) => {
    if (!key || Object.keys(key).some(k => !['sessionId', 'turn', 'endSeq', 'answerSeq'].includes(k)) ||
        typeof key.sessionId !== 'string' || !key.sessionId || ![key.turn, key.endSeq, key.answerSeq].every(Number.isSafeInteger))
      return failure('\u0418\u0434\u0435\u043D\u0442\u0438\u0444\u0438\u043A\u0430\u0442\u043E\u0440 \u044D\u0442\u043E\u0433\u043E \u043E\u0442\u0432\u0435\u0442\u0430 \u043D\u0435\u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0442\u0435\u043B\u0435\u043D.');
    const offer = resolve(key);
    if (!offer) return failure('\u0421\u0441\u044B\u043B\u043A\u0430 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0430\u0441\u044C; \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439\u0442\u0435 \u043E\u0442\u0432\u0435\u0442 \u0438\u0437 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E \u0434\u0438\u0430\u043B\u043E\u0433\u0430.');
    const hex = createHash('sha256').update(JSON.stringify([key.sessionId, key.turn, key.endSeq, key.answerSeq, offer.path])).digest('hex');
    const groupId = [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join('-');
    const folder = join(directory, 'answer-claims'), claim = join(folder, hex);
    const existing = async () => {
      const record = await group(offer.path, groupId);
      return record ? { ok: true, value: { path: offer.path, groupId, undoneAt: record.undoneAt ?? null } }
        : failure('\u042D\u0442\u043E\u0442 \u043E\u0442\u0432\u0435\u0442 \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D, \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D\u043D\u043E\u0439 \u0437\u0430\u043F\u0438\u0441\u0438 \u043F\u043E\u043A\u0430 \u043D\u0435\u0442.');
    };
    if (existsSync(claim)) return existing();
    if (!write) return { ok: true, value: { path: offer.path } };
    if (active.has(claim)) return failure('\u042D\u0442\u043E\u0442 \u043E\u0442\u0432\u0435\u0442 \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442\u0441\u044F.');
    active.add(claim);
    try {
      const doc = await read(offer.path, key);
      if (!doc.ok) return doc;
      if (doc.value.canonical !== offer.path || resolve(key)?.body !== offer.body) return failure('\u0421\u0441\u044B\u043B\u043A\u0430 \u0438\u043B\u0438 \u043E\u0442\u0432\u0435\u0442 \u0443\u0436\u0435 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C.');
      mkdirSync(folder, { recursive: true });
      // An exclusive, durable claim also covers a crash between file save and
      // recording its undo group. Unknown outcomes cannot append a second copy.
      let fd;
      try { fd = openSync(claim, 'wx', 0o600); }
      catch (error) { if (error.code === 'EEXIST') return existing(); throw error; }
      try { fsyncSync(fd); } finally { closeSync(fd); }
      const text = doc.value.text, separator = !text || /(?:\r?\n){2}$/u.test(text) ? '' : /[\r\n]$/u.test(text) ? '\n' : '\n\n';
      const check = () => {
        if (resolve(key)?.body !== offer.body) throw Object.assign(new Error('\u0421\u0441\u044B\u043B\u043A\u0430 \u0438\u043B\u0438 \u043E\u0442\u0432\u0435\u0442 \u0443\u0436\u0435 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C.'), {code: 'MP_ANSWER_REVOKED'});
      };
      const result = await apply({ path: offer.path, position: 'end', baseRevisionId: doc.value.revisionId, newString: separator + offer.body }, key, {groupId, check});
      if (!result.ok) {
        if (result.error?.prewrite === true || ['MP_ANSWER_REVOKED', 'MP_DOC_STALE', 'FS_STALE_VERSION', 'FS_SANDBOX_DENIED',
            'MP_DOC_UNSAVED_ELSEWHERE', 'MP_DOC_ORPHAN_DRAFT', 'MP_DOC_EXTERNAL_CONFLICT', 'MP_DOC_MIRROR_READONLY'].includes(result.error?.code)) unlinkSync(claim);
        return result;
      }
      return existing();
    } finally { active.delete(claim); }
  };
}

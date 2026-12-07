// Bounded excerpt of the *visible* conversation around an explicit
// "参考刚才的讨论 / 按前面的约定" edit request.
//
// Only direct human user text and model-published assistant text are eligible.
// Reasoning, tool calls/results, system prompt, runtime reminders, injected
// context, permission/approval traffic and unbounded transcripts never enter
// the excerpt. The excerpt starts at the most recent user message that shares a
// topic term with the current request and stops at the first later user message
// that is a different task, so an unrelated earlier task is not dragged in.
//
// The plugin's own isolated edit turns (persisted user instruction + assistant
// result) are excluded by their `mp-edit-` message ids / rpc ids.

const DEFAULTS = Object.freeze({
  candidateWindow: 18,
  maxMessages: 6,
  maxChars: 6000,
  perMessageChars: 1600,
  maxTerms: 24,
});

const INTERNAL_TEXT_PREFIXES = [
  '<system-reminder>',
  'The following information describes your current session',
  'Current runtime context',
];

const META_REFERENCE_PHRASES = [
  '\u0421\u043F\u0440\u0430\u0432\u043A\u0430', '\u0421\u043C. \u0442\u0430\u043A\u0436\u0435', '\u0422\u043E\u043B\u044C\u043A\u043E \u0447\u0442\u043E', '\u0422\u043E\u043B\u044C\u043A\u043E \u0441\u0435\u0439\u0447\u0430\u0441', '\u041E\u0431\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u0435', '\u0414\u0438\u0430\u043B\u043E\u0433', '\u041E\u0431\u0449\u0435\u043D\u0438\u0435', '\u0412\u044B\u0448\u0435', '\u0414\u043E', '\u0412\u044B\u0448\u0435 \u043F\u043E \u0442\u0435\u043A\u0441\u0442\u0443', '\u041F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0438\u0439 \u0442\u0435\u043A\u0441\u0442',
  '\u0412\u044B\u0448\u0435\u0441\u043A\u0430\u0437\u0430\u043D\u043D\u043E\u0435', '\u041F\u0440\u043E\u0448\u043B\u044B\u0439 \u0440\u0430\u0443\u043D\u0434', '\u041F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0438\u0439', '\u041F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0438\u0439 \u0430\u0431\u0437\u0430\u0446', '\u0412\u044B\u0448\u0435\u0443\u043F\u043E\u043C\u044F\u043D\u0443\u0442\u043E\u0435', '\u0420\u0430\u043D\u0435\u0435', '\u0414\u043E\u0433\u043E\u0432\u043E\u0440\u0451\u043D\u043D\u043E\u0441\u0442\u044C', '\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C', '\u041E\u0441\u0442\u0430\u0432\u0438\u0442\u044C \u043A\u0430\u043A \u0435\u0441\u0442\u044C', '\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0435\u043D\u0438\u0435',
  '\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0435\u043D\u0438\u0435', '\u0414\u0430\u043B\u0435\u0435', '\u0421\u043E\u0433\u043B\u0430\u0441\u043D\u043E', '\u0412 \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0438\u0438 \u0441', '\u041D\u0430 \u043E\u0441\u043D\u043E\u0432\u0430\u043D\u0438\u0438', '\u041E\u0431\u043E\u0441\u043D\u043E\u0432\u0430\u043D\u0438\u0435', '\u0421 \u0443\u0447\u0451\u0442\u043E\u043C', '\u041D\u0435\u043C\u043D\u043E\u0433\u043E', '\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C', '\u0417\u0430\u043C\u0435\u043D\u0438\u0442\u044C \u043D\u0430', '\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C',
  '\u0417\u0434\u0435\u0441\u044C', '\u042D\u0442\u043E\u0442 \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442', '\u0421\u043E\u0434\u0435\u0440\u0436\u0438\u043C\u043E\u0435', '\u0422\u0440\u0435\u0431\u043E\u0432\u0430\u043D\u0438\u0435', '\u0421\u043F\u043E\u0441\u043E\u0431', '\u0424\u043E\u0440\u043C\u0430\u0442', '\u041E\u043F\u0438\u0441\u0430\u043D\u0438\u0435', '\u041C\u043D\u0435\u043D\u0438\u0435', '\u0412\u044B\u0432\u043E\u0434', '\u0412\u0430\u0440\u0438\u0430\u043D\u0442', '\u041F\u043B\u0430\u043D',
  '\u0424\u043E\u0440\u043C\u0443\u043B\u0438\u0440\u043E\u0432\u043A\u0430', '\u041E\u0442\u0432\u0435\u0442', '\u041E\u0442\u043A\u043B\u0438\u043A', '\u0420\u0435\u0446\u0435\u043D\u0437\u0438\u044F', '\u041A\u043E\u043D\u0442\u0435\u043A\u0441\u0442', '\u0421\u0432\u0435\u0440\u043A\u0430', '\u0423\u0442\u043E\u0447\u043D\u0438\u0442\u044C', '\u042D\u0442\u043E\u0442 \u043F\u0443\u043D\u043A\u0442',
];

const SHORT_FOLLOW_UP = /^(?:继续|接着|好的?|嗯+|对|是的|然后|可以|行|谢谢|收到|明白)[。！？!?，,\s]*$/;

function textOfMessage(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  const parts = [];
  for (const block of content) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') continue;
    if (block.text.length === 0) continue;
    parts.push(block.text);
  }
  return parts.join('\n');
}

function isInternalText(text) {
  const head = text.trimStart();
  for (const prefix of INTERNAL_TEXT_PREFIXES) if (head.startsWith(prefix)) return true;
  return false;
}

function isOwnEdit(message) {
  const id = typeof message?.id === 'string' ? message.id : '';
  if (id.startsWith('mp-edit-')) return true;
  const source = message && typeof message.source === 'object' ? message.source : {};
  return typeof source.rpcId === 'string' && source.rpcId.startsWith('mp-edit:');
}

/**
 * Project derived model messages to visible conversation turns.
 *
 * @param {readonly unknown[]} messages - `Session.deriveMessages()` output.
 * @returns {{ role: 'user' | 'assistant', text: string }[]}
 */
export function visibleDiscussionMessages(messages) {
  const out = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const source = message.source && typeof message.source === 'object' ? message.source : {};
    if (role === 'user' && source.kind !== 'user') continue;
    if (isOwnEdit(message)) continue;
    const text = textOfMessage(message);
    if (!text.trim()) continue;
    if (isInternalText(text)) continue;
    out.push({ role, text });
  }
  return out;
}

function cleanupQuery(query, maxChars) {
  let text = String(query || '');
  if (text.length > maxChars) text = text.slice(0, maxChars);
  for (const phrase of META_REFERENCE_PHRASES) text = text.split(phrase).join(' ');
  return text;
}

function queryTerms(query, maxTerms) {
  const text = cleanupQuery(query, 8000).toLowerCase();
  const terms = new Set();
  for (const word of text.match(/[a-z0-9_]{2,}/g) || []) {
    terms.add(word);
    if (terms.size >= maxTerms) return [...terms];
  }
  const han = text.replace(/[^\u3400-\u9fff]/g, '');
  for (let i = 0; i + 1 < han.length; i += 1) {
    terms.add(han.slice(i, i + 2));
    if (terms.size >= maxTerms) break;
  }
  return [...terms];
}

function overlapScore(text, terms) {
  if (!terms.length) return 0;
  const haystack = text.toLowerCase();
  let score = 0;
  for (const term of terms) if (haystack.includes(term)) score += 1;
  return score;
}

function clip(text, limit) {
  if (text.length <= limit) return { text, clipped: false };
  return { text: text.slice(0, Math.max(0, limit - 1)) + '…', clipped: true };
}

/**
 * Build a bounded, topic-coherent excerpt of the recent visible discussion.
 *
 * The anchor is the most recent user message that shares a topic term with the
 * request (intent + selected text + file name), falling back to the most recent
 * matching message. Messages after the anchor are kept through the assistant
 * reply and a continuing same-topic exchange; the first later user message that
 * shares no topic term (and is not a short follow-up) ends the excerpt. No
 * matching topic means no excerpt rather than an unrelated task.
 *
 * @param {readonly unknown[]} messages - `Session.deriveMessages()` output.
 * @param {string} query - intent + selected text + file name.
 * @param {Partial<typeof DEFAULTS>} [options]
 * @returns {{ text: string, count: number, truncated: boolean, matched: boolean }}
 */
export function extractDiscussionExcerpt(messages, query, options = {}) {
  const opts = { ...DEFAULTS, ...(options && typeof options === 'object' ? options : {}) };
  const visible = visibleDiscussionMessages(messages);
  if (!visible.length) return { text: '', count: 0, truncated: false, matched: false };

  const window = visible.slice(-Math.max(1, opts.candidateWindow));
  const terms = queryTerms(query, Math.max(1, opts.maxTerms));
  if (!terms.length) return { text: '', count: 0, truncated: false, matched: false };
  const scored = window.map((message, index) => ({
    ...message,
    index,
    score: overlapScore(message.text, terms),
  }));

  let anchor = -1;
  for (let i = scored.length - 1; i >= 0; i -= 1) {
    if (scored[i].role === 'user' && scored[i].score > 0) { anchor = i; break; }
  }
  if (anchor < 0) {
    for (let i = scored.length - 1; i >= 0; i -= 1) {
      if (scored[i].score > 0) { anchor = i; break; }
    }
    while (anchor > 0 && scored[anchor].role !== 'user') anchor -= 1;
  }
  if (anchor < 0) return { text: '', count: 0, truncated: false, matched: false };

  const selected = [];
  let sawAssistant = false;
  for (let i = anchor; i < scored.length; i += 1) {
    const message = scored[i];
    if (i > anchor && message.role === 'user' && message.score === 0 && sawAssistant
      && !SHORT_FOLLOW_UP.test(message.text.trim())) {
      break;
    }
    selected.push(message);
    if (message.role === 'assistant') sawAssistant = true;
    if (selected.length >= Math.max(1, opts.maxMessages)) break;
  }

  const bounded = [];
  let used = 0;
  let truncated = false;
  for (const message of selected) {
    const clipped = clip(message.text, Math.max(160, opts.perMessageChars));
    if (clipped.clipped) truncated = true;
    let text = clipped.text;
    if (used + text.length > opts.maxChars) {
      const remaining = Math.max(0, opts.maxChars - used);
      if (bounded.length && remaining < 160) { truncated = true; break; }
      text = clip(message.text, Math.max(80, remaining)).text;
      truncated = true;
    }
    bounded.push({ role: message.role, text });
    used += text.length;
    if (used >= opts.maxChars) { truncated = true; break; }
  }

  const text = bounded
    .map((message) => (message.role === 'user' ? '\u041F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u044C:' : '\u0410\u0441\u0441\u0438\u0441\u0442\u0435\u043D\u0442:') + message.text)
    .join('\n\n');
  return { text, count: bounded.length, truncated, matched: bounded.length > 0 };
}

export const DISCUSSION_EXCERPT_DEFAULTS = DEFAULTS;

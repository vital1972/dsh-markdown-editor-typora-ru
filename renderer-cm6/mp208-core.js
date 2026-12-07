// mp208-core.js — MP208-UI pure selection / quote / edit / math payload layer.
//
// No DOM, no CodeMirror import: the caller passes the real CM6 Text object and
// the engine selection read at click time. Kept dependency-free so the same
// functions are used by the renderer and by node:test.
//
// The only authority for text/positions is the engine snapshot. This module
// never truncates a selection silently: a payload that exceeds its budget
// returns an explicit failure and the UI must refuse or ask for an on-demand read.
(function (root) {
  'use strict';

  var MAX_QUOTE_CHARS = 262144;   // native quote composer guard (256 KiB)
  var MAX_EDIT_INLINE = 16384;    // inline snapshot budget (UTF-8 bytes) for a restricted edit
  var MAX_EDIT_BYTES = 32768;     // host readSelection budget / UI hard stop
  var MAX_EDIT_INTENT = 2000;
  var MAX_MATH_BODY = 24000;      // math request body budget
  var MAX_MATH_CONTEXT = 4000;    // neighbour context budget
  var MAX_MATH_LINES = 3;         // neighbour lines on each side

  function byteLength(text) {
    try {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(String(text)).length;
    } catch (error) { /* fall through */ }
    return String(text).length * 2;
  }

  function basename(file) {
    var s = String(file || '');
    var cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return cut >= 0 ? s.slice(cut + 1) : s;
  }

  function lineOf(doc, pos) {
    try { return doc.lineAt(pos); } catch (error) { return null; }
  }

  function lineSpan(doc, ranges, fallbackStart, fallbackEnd) {
    var l0 = Number.isSafeInteger(fallbackStart) ? fallbackStart : null;
    var l1 = Number.isSafeInteger(fallbackEnd) ? fallbackEnd : null;
    if (doc && ranges && ranges.length) {
      var first = lineOf(doc, ranges[0].from);
      var last = lineOf(doc, ranges[ranges.length - 1].to);
      if (first) l0 = first.number;
      if (last) l1 = last.number;
    }
    if (!Number.isSafeInteger(l0) || l0 < 1) l0 = 1;
    if (!Number.isSafeInteger(l1) || l1 < l0) l1 = l0;
    return { lineStart: l0, lineEnd: l1 };
  }

  /** Validate renderer-supplied ranges against the same snapshot length. */
  function normalizeRanges(ranges, docLength) {
    if (!Array.isArray(ranges) || ranges.length === 0) {
      return { ok: false, code: 'NO_SELECTION', message: '\u041D\u0435\u0442 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0441\u0441\u044B\u043B\u043A\u0438' };
    }
    if (ranges.length > 64) {
      return { ok: false, code: 'TOO_MANY_RANGES', message: '\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u043C\u043D\u043E\u0433\u043E \u0444\u0440\u0430\u0433\u043C\u0435\u043D\u0442\u043E\u0432 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F (\u043D\u0435 \u0431\u043E\u043B\u0435\u0435 64)' };
    }
    var out = [];
    for (var i = 0; i < ranges.length; i += 1) {
      var item = ranges[i] || {};
      var from = Number(item.from);
      var to = Number(item.to);
      var text = typeof item.text === 'string' ? item.text : null;
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) {
        return { ok: false, code: 'BAD_RANGE', message: '\u041D\u0435\u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0442\u0435\u043B\u044C\u043D\u0430\u044F \u043F\u043E\u0437\u0438\u0446\u0438\u044F \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F' };
      }
      if (Number.isSafeInteger(docLength) && to > docLength) {
        return { ok: false, code: 'RANGE_OUT_OF_DOC', message: '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0432\u044B\u0445\u043E\u0434\u0438\u0442 \u0437\u0430 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0441\u043D\u0438\u043C\u043E\u043A' };
      }
      if (text === null) text = '';
      if (text.length !== to - from) {
        return { ok: false, code: 'RANGE_TEXT_MISMATCH', message: '\u0422\u0435\u043A\u0441\u0442 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F \u0438 \u0434\u043B\u0438\u043D\u0430 \u043F\u043E\u0437\u0438\u0446\u0438\u0438 \u043D\u0435 \u0441\u043E\u0432\u043F\u0430\u0434\u0430\u044E\u0442' };
      }
      if (out.length && from < out[out.length - 1].to) {
        return { ok: false, code: 'RANGE_OVERLAP', message: '\u0424\u0440\u0430\u0433\u043C\u0435\u043D\u0442\u044B \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F \u043F\u0435\u0440\u0435\u043A\u0440\u044B\u0432\u0430\u044E\u0442\u0441\u044F' };
      }
      out.push({ from: from, to: to, text: text });
    }
    return { ok: true, ranges: out };
  }

  function envelopeFromView(view, nonce) {
    if (!view || !view.state || !view.state.doc) {
      return { ok: false, code: 'NO_VIEW', message: '\u0421\u043D\u0438\u043C\u043E\u043A \u0440\u0435\u0434\u0430\u043A\u0442\u043E\u0440\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D' };
    }
    var state = view.state;
    var ranges = [];
    var parts = [];
    var input = state.selection.ranges || [];
    for (var i = 0; i < input.length; i += 1) {
      var r = input[i];
      var from = Math.min(r.from, r.to);
      var to = Math.max(r.from, r.to);
      if (to <= from) continue;
      var text = state.doc.sliceString(from, to);
      ranges.push({ from: from, to: to, text: text });
      parts.push(text);
    }
    if (!ranges.length) return { ok: false, code: 'NO_SELECTION', message: '\u041D\u0435\u0442 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F \u0434\u043B\u044F \u0441\u0441\u044B\u043B\u043A\u0438' };
    var span = lineSpan(state.doc, ranges);
    return {
      ok: true,
      text: parts.join('\n\n'),
      ranges: ranges,
      docLength: state.doc.length,
      lineStart: span.lineStart,
      lineEnd: span.lineEnd,
      lines: state.doc.lines,
      capturedAt: Date.now(),
      nonce: String(nonce || (Date.now().toString(36) + Math.random().toString(36).slice(2))),
    };
  }

  function quotePayload(input) {
    var opts = input || {};
    var rangeCheck = normalizeRanges(opts.ranges, opts.docLength);
    if (!rangeCheck.ok) return rangeCheck;
    var paths = String(opts.path || '').trim();
    var file = basename(paths) || '(\u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0431\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F)';
    var span = lineSpan(opts.doc, rangeCheck.ranges, opts.lineStart, opts.lineEnd);
    var body = opts.text;
    if (typeof body !== 'string') {
      body = rangeCheck.ranges.map(function (r) { return r.text; }).join('\n\n');
    }
    var text;
    if (rangeCheck.ranges.length > 1) {
      text = rangeCheck.ranges.map(function (r, i) {
        return (i ? '\n\n---\n\n' : '') + r.text;
      }).join('');
    } else {
      text = body;
    }
    var sourceLine = '\u0421\u0441\u044B\u043B\u043A\u0430 \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0447\u0442\u0435\u043D\u0438\u044F:' + (paths || '(\u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0431\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F)') + ' \u00B7 \u0441\u0438\u043C\u0432\u043E\u043B \u2116' + span.lineStart
      + (span.lineEnd !== span.lineStart ? '–' + span.lineEnd : '') + ' \u0441\u0442\u0440.';
    var full = sourceLine + '\n\n' + text;
    if (full.length > MAX_QUOTE_CHARS) {
      return {
        ok: false,
        code: 'QUOTE_TOO_LARGE',
        message: '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0432\u0435\u043B\u0438\u043A\u043E (' + Math.ceil(full.length / 1024) + ' KB), \u0443\u043C\u0435\u043D\u044C\u0448\u0438\u0442\u0435 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0441\u0441\u044B\u043B\u043A\u0443',
      };
    }
    var summary = {
      label: file + ' \u00B7 \u0441\u0438\u043C\u0432\u043E\u043B \u2116' + span.lineStart + (span.lineEnd !== span.lineStart ? '–' + span.lineEnd : '') + ' \u0441\u0442\u0440.',
      title: text.split(/\r?\n/).find(function (line) { return line.trim() !== ''; }) || file,
      detail: full.length + ' \u00B7 ' + rangeCheck.ranges.length + ' \u0430\u0431\u0437.',
    };
    if (summary.title.length > 120) summary.title = summary.title.slice(0, 117) + '…';
    return {
      ok: true,
      text: full,
      summary: summary,
      meta: {
        kind: 'readonly-quote',
        path: paths,
        lineStart: span.lineStart,
        lineEnd: span.lineEnd,
        rangeCount: rangeCheck.ranges.length,
        chars: full.length,
        bytes: byteLength(full),
      },
    };
  }

  function editSelectionBody(sel) {
    var ranges = sel && Array.isArray(sel.ranges) ? sel.ranges : [];
    if (ranges.length > 1) {
      return ranges.map(function (r, i) { return '[\u0430\u0431\u0437\u0430\u0446 ' + (i + 1) + ']\n' + r.text; }).join('\n\n');
    }
    if (ranges.length) return ranges[0].text;
    return sel && typeof sel.text === 'string' ? sel.text : '';
  }

  function replacementsHint(count) {
    return 'replacements=[\u0442\u0435\u043A\u0441\u0442 \u043F\u043E\u0441\u043B\u0435 \u0437\u0430\u043C\u0435\u043D\u044B \u043A\u0430\u0436\u0434\u043E\u0433\u043E \u0430\u0431\u0437\u0430\u0446\u0430] (\u0432 \u043F\u043E\u0440\u044F\u0434\u043A\u0435 \u0430\u0431\u0437\u0430\u0446\u0435\u0432 \u043E\u0440\u0438\u0433\u0438\u043D\u0430\u043B\u0430, \u0432\u0441\u0435\u0433\u043E ' + count + ' \u043F\u043E\u0437\u0438\u0446\u0438\u0439)';
  }

  function editRequest(input) {
    var opts = input || {};
    var intent = String(opts.intent || '').trim();
    if (!intent) return { ok: false, code: 'EDIT_INTENT_REQUIRED', message: '\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0443\u043A\u0430\u0436\u0438\u0442\u0435, \u0447\u0442\u043E \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C' };
    if (intent.length > MAX_EDIT_INTENT) {
      return { ok: false, code: 'EDIT_INTENT_TOO_LARGE', message: '\u0421\u043B\u0438\u0448\u043A\u043E\u043C \u0434\u043B\u0438\u043D\u043D\u043E\u0435 \u043D\u0430\u043C\u0435\u0440\u0435\u043D\u0438\u0435 \u043F\u0440\u0430\u0432\u043A\u0438 (\u043D\u0435 \u0431\u043E\u043B\u0435\u0435 ' + MAX_EDIT_INTENT + ' \u0441\u0438\u043C\u0432.)' };
    }
    var rangeCheck = normalizeRanges(opts.ranges, opts.docLength);
    if (!rangeCheck.ok) return rangeCheck;
    var path = String(opts.path || '').trim();
    var selectionId = String(opts.selectionId || '').trim();
    if (!path || !selectionId) return { ok: false, code: 'EDIT_TARGET_MISSING', message: '\u0423 \u0446\u0435\u043B\u0438 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F \u043D\u0435\u0442 \u0444\u0430\u0439\u043B\u0430 \u0438\u043B\u0438 \u0438\u0434\u0435\u043D\u0442\u0438\u0444\u0438\u043A\u0430\u0442\u043E\u0440\u0430 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F' };
    var span = lineSpan(opts.doc, rangeCheck.ranges, opts.lineStart, opts.lineEnd);
    var body = typeof opts.text === 'string' ? opts.text : rangeCheck.ranges.map(function (r) { return r.text; }).join('\n\n');
    if (byteLength(body) > MAX_EDIT_BYTES) {
      return { ok: false, code: 'EDIT_SELECTION_TOO_LARGE', message: '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0431\u043E\u043B\u044C\u0448\u0435 32 KiB \u2014 \u0443\u043C\u0435\u043D\u044C\u0448\u0438\u0442\u0435 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435 (\u043F\u0440\u0435\u0434\u0435\u043B \u0440\u0430\u0437\u043E\u0432\u043E\u0433\u043E \u0447\u0442\u0435\u043D\u0438\u044F \u043F\u043E \u0437\u0430\u043F\u0440\u043E\u0441\u0443 \u0434\u043B\u044F \u043C\u043E\u0434\u0435\u043B\u0438 \u2014 32 KiB)' };
    }
    var inlineBudget = Number.isSafeInteger(opts.inlineBudget) ? opts.inlineBudget : MAX_EDIT_INLINE;
    var inline = byteLength(body) <= inlineBudget;
    if (!inline && opts.readSelection !== true) {
      return {
        ok: false,
        code: 'EDIT_SELECTION_TOO_LARGE',
        message: '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0432\u0435\u043B\u0438\u043A\u043E (' + body.length + ' \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432), \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u0445\u043E\u0441\u0442 \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442 \u0447\u0442\u0435\u043D\u0438\u0435 \u043F\u043E \u0437\u0430\u043F\u0440\u043E\u0441\u0443; \u0443\u043C\u0435\u043D\u044C\u0448\u0438\u0442\u0435 \u0434\u0438\u0430\u043F\u0430\u0437\u043E\u043D \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0435',
      };
    }
    var multi = rangeCheck.ranges.length > 1;
    var pathArg = 'path=' + JSON.stringify(path);
    var idArg = 'selectionId=' + JSON.stringify(selectionId);
    var action = multi
      ? replacementsHint(rangeCheck.ranges.length)
      : 'newString=\"\u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0446\u0435\u043B\u0438\u043A\u043E\u043C \u043F\u043E\u0441\u043B\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F\"';
    var label = '\u2116 ' + span.lineStart + (span.lineEnd !== span.lineStart ? '–' + span.lineEnd : '') + ' \u0441\u0442\u0440.';
    var lines = [intent];
    if (inline) {
      lines.push(
        '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u043D\u043E, \u0432\u044B\u0437\u043E\u0432\u0438\u0442\u0435 markdown \u043D\u0430\u043F\u0440\u044F\u043C\u0443\u044E.',
        'markdown：action="editSelection",' + pathArg + ',' + idArg + ',' + action,
        '\u0418\u0441\u0445\u043E\u0434\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 (' + label + (multi ? '，' + rangeCheck.ranges.length + ' \u0430\u0431\u0437., \u043F\u043E \u043F\u043E\u0440\u044F\u0434\u043A\u0443 \u0430\u0431\u0437\u0430\u0446\u0435\u0432' : '') + '）：',
        editSelectionBody({ ranges: rangeCheck.ranges, text: body }),
      );
    } else {
      lines.push(
        '\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0439\u0442\u0435: markdown: action=\"readSelection\",' + pathArg + ',' + idArg,
        '\u0418\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0435\u0449\u0451: markdown: action=\"editSelection\",' + pathArg + ',' + idArg + ',' + action,
        '\u0418\u0441\u0445\u043E\u0434\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 \u043D\u0435 \u0432\u0441\u0442\u0440\u043E\u0435\u043D (' + body.length + ' \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432).',
      );
    }
    var message = lines.join('\n');
    return {
      ok: true,
      mode: inline ? 'inline' : 'read-on-demand',
      message: message,
      path: path,
      selectionId: selectionId,
      lineStart: span.lineStart,
      lineEnd: span.lineEnd,
      summary: {
        label: basename(path) + ' \u00B7 \u0441\u0438\u043C\u0432\u043E\u043B \u2116' + span.lineStart + (span.lineEnd !== span.lineStart ? '–' + span.lineEnd : '') + ' \u0441\u0442\u0440.',
        title: intent.slice(0, 120),
        detail: inline ? ('\u041E\u0440\u0438\u0433\u0438\u043D\u0430\u043B \u043E\u0434\u0438\u043D \u0440\u0430\u0437 \u00B7 ' + body.length + ' \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432') : ('\u0427\u0442\u0435\u043D\u0438\u0435 \u043F\u043E \u0437\u0430\u043F\u0440\u043E\u0441\u0443 \u00B7 ' + body.length + ' \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432'),
      },
      meta: {
        kind: 'restricted-edit', mode: inline ? 'inline' : 'read-on-demand',
        promptVersion: '2.0.18',
        chars: message.length, bytes: byteLength(message), selectionChars: body.length,
        rangeCount: rangeCheck.ranges.length, multi: multi,
        toolCalls: inline ? 1 : 2,
      },
    };
  }

  function mathPayload(input) {
    var opts = input || {};
    var doc = opts.doc;
    if (!doc) return { ok: false, code: 'NO_VIEW', message: '\u0421\u043D\u0438\u043C\u043E\u043A \u0440\u0435\u0434\u0430\u043A\u0442\u043E\u0440\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D' };
    var from = Math.max(0, Math.min(Number(opts.from) || 0, doc.length));
    var to = Math.max(from, Math.min(Number(opts.to) || from, doc.length));
    var hasSelection = to > from;
    var end = hasSelection ? to : Math.min(doc.length, from + 400);
    var body = typeof opts.body === 'string' ? opts.body : doc.sliceString(from, end);
    var l0 = doc.lineAt(from).number;
    var l1 = doc.lineAt(end).number;
    var bodyBudget = Number.isSafeInteger(opts.bodyBudget) ? opts.bodyBudget : MAX_MATH_BODY;
    if (body.length > bodyBudget) {
      return {
        ok: false,
        code: 'MATH_SELECTION_TOO_LARGE',
        message: '\u0412\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u0435 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0432\u0435\u043B\u0438\u043A\u043E (' + Math.ceil(body.length / 1024) + ' \u041A\u0411), \u0418\u0418 \u0434\u043B\u044F \u043C\u0430\u0442\u0435\u043C\u0430\u0442\u0438\u043A\u0438 \u043F\u043E\u043A\u0430 \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442 \u0447\u0442\u0435\u043D\u0438\u0435 \u043F\u043E \u0442\u0440\u0435\u0431\u043E\u0432\u0430\u043D\u0438\u044E; \u0441\u043E\u043A\u0440\u0430\u0442\u0438\u0442\u0435 \u043E\u0431\u044A\u0451\u043C',
      };
    }
    var ask = String(opts.ask || '').trim();
    if (!ask) return { ok: false, code: 'MATH_ASK_REQUIRED', message: '\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u043C\u0430\u0442\u0435\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0439 \u0432\u043E\u043F\u0440\u043E\u0441' };
    // Neighbour context excludes every selected line, so the selected body can
    // never appear a second time through the context block.
    var before = [];
    var after = [];
    for (var n = l0 - 1; n >= Math.max(1, l0 - MAX_MATH_LINES); n -= 1) before.unshift(doc.line(n).text);
    for (var m = l1 + 1; m <= Math.min(doc.lines, l1 + MAX_MATH_LINES); m += 1) after.push(doc.line(m).text);
    var contextBudget = Number.isSafeInteger(opts.contextBudget) ? opts.contextBudget : MAX_MATH_CONTEXT;
    var context = before.concat(after);
    var used = context.join('\n');
    while (context.length > 0 && used.length > contextBudget) {
      if (before.length >= after.length) { before.shift(); } else { after.pop(); }
      context = before.concat(after);
      used = context.join('\n');
    }
    var header = '\ud83d\udcd0 \u041C\u0430\u0442\u0435\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0439 \u0437\u0430\u043F\u0440\u043E\u0441 \u00B7 ' + String(opts.intentLabel || '\u041C\u0430\u0442\u0435\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438\u0435 \u0440\u0430\u0441\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u044F');
    var lines = [
      header,
      '\u041F\u043E\u0437\u0438\u0446\u0438\u044F: \u0441\u0442\u0440\u043E\u043A\u0430 ' + l0 + '–' + l1 + ' \u0441\u0442\u0440.' + (hasSelection ? '(\u0432\u044B\u0431\u0440\u0430\u043D\u043E)' : '(400 \u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432 \u043E\u0442 \u043A\u0443\u0440\u0441\u043E\u0440\u0430)'),
      '',
      '[\u0421\u043E\u0434\u0435\u0440\u0436\u0430\u043D\u0438\u0435]',
      '````md',
      body,
      '````',
    ];
    if (context.length) {
      lines.push('', '[\u0421\u043E\u0441\u0435\u0434\u043D\u0438\u0439 \u0442\u0435\u043A\u0441\u0442, \u0441\u0442\u0440\u043E\u043A\u0438 \u0432\u044B\u0434\u0435\u043B\u0435\u043D\u0438\u044F \u0438\u0441\u043A\u043B\u044E\u0447\u0435\u043D\u044B; \u0441\u0442\u0440\u043E\u043A\u0430 ' + l0 + '–' + l1 + ' \u0441\u0442\u0440\u043E\u043A\u0438 \u043D\u0435 \u0432\u0445\u043E\u0434\u044F\u0442]', '````md', used, '````');
    }
    lines.push(
      '',
      '\u0422\u0440\u0435\u0431\u043E\u0432\u0430\u043D\u0438\u0435:' + ask,
      '',
      '(\u042D\u0442\u043E \u0437\u0430\u043F\u0440\u043E\u0441 \u043D\u0430 \u043C\u0430\u0442\u0435\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u043E\u0435 \u0440\u0430\u0441\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u0435 \u043E\u0442 \u0440\u0435\u0434\u0430\u043A\u0442\u043E\u0440\u0430 MarkPilot: \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u043C\u043E\u0435 \u2014 \u0438\u0441\u0445\u043E\u0434\u043D\u044B\u0439 \u043A\u043E\u0434 Markdown + LaTeX,'
        + '\u0424\u043E\u0440\u043C\u0443\u043B\u044B \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u044E\u0442\u0441\u044F \u043A\u0430\u043A $$\u2026$$ \u0438\u043B\u0438 $\u2026$. \u041E\u0441\u0442\u0430\u0432\u043B\u044F\u0439\u0442\u0435 LaTeX \u043A\u0430\u043A \u0435\u0441\u0442\u044C, \u043D\u0435 \u043F\u0440\u0435\u0432\u0440\u0430\u0449\u0430\u0439\u0442\u0435 \u0435\u0433\u043E \u0432 \u043E\u0442\u0432\u0435\u0442\u0435 \u0432 \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435 \u0438\u043B\u0438 \u043F\u0440\u043E\u0441\u0442\u043E\u0439 \u0442\u0435\u043A\u0441\u0442.)',
    );
    var text = lines.join('\n');
    return {
      ok: true,
      text: text,
      meta: {
        intent: String(opts.intent || ''),
        lineStart: l0,
        lineEnd: l1,
        hasSelection: hasSelection,
        bodyChars: body.length,
        contextChars: used.length,
        contextLines: context.length,
        totalChars: text.length,
        totalBytes: byteLength(text),
      },
    };
  }

  function formatQuoteLines(text) {
    return String(text || '').split(/\r?\n/).map(function (line) { return '> ' + line; }).join('\n');
  }

  var api = {
    MAX_QUOTE_CHARS: MAX_QUOTE_CHARS,
    MAX_EDIT_INLINE: MAX_EDIT_INLINE,
    MAX_EDIT_BYTES: MAX_EDIT_BYTES,
    MAX_EDIT_INTENT: MAX_EDIT_INTENT,
    MAX_MATH_BODY: MAX_MATH_BODY,
    MAX_MATH_CONTEXT: MAX_MATH_CONTEXT,
    byteLength: byteLength,
    basename: basename,
    normalizeRanges: normalizeRanges,
    lineSpan: lineSpan,
    envelopeFromView: envelopeFromView,
    quotePayload: quotePayload,
    editRequest: editRequest,
    editSelectionBody: editSelectionBody,
    replacementsHint: replacementsHint,
    mathPayload: mathPayload,
    formatQuoteLines: formatQuoteLines,
  };

  if (root) root.__MP208 = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));

'use strict';
const { TextDecoder } = require('node:util');
const encodingError = message => Object.assign(new Error(message), { code: 'MP_ENCODING' });

function isBinary(bytes) {
  const head = bytes.subarray(0, 4096), b = i => head[i];
  const begins = value => head.length >= value.length && head.subarray(0, value.length).equals(Buffer.from(value, 'binary'));
  const bmp = begins('BM') && head.length >= 26 && head.readUInt16LE(6) === 0 && head.readUInt16LE(8) === 0
    && [12, 40, 52, 56, 64, 108, 124].includes(head.readUInt32LE(14));
  const magic = begins('\x89PNG\r\n\x1a\n')
    || (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff)
    || begins('GIF87a') || begins('GIF89a') || bmp
    || /^%PDF-\d\.\d/.test(head.subarray(0, 8).toString('ascii'))
    || begins('PK\x03\x04') || begins('PK\x05\x06') || begins('PK\x07\x08')
    || begins('\x7fELF')
    || (begins('RIFF') && head.length >= 12 && ['WEBP', 'WAVE', 'AVI '].includes(head.subarray(8, 12).toString('ascii')))
    || (b(0) === 0 && b(1) === 0 && b(2) === 1 && b(3) === 0);
  let printable = 0;
  for (const c of head) if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 128) printable++;
  return magic || (head.includes(0) && head.length && printable / head.length < 0.8);
}

// Open and reload share strict decoding. Never invent replacement characters for bad bytes.
function decodeDocument(bytes, file = '') {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0)
    || (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff)) {
    throw encodingError('\u0424\u0430\u0439\u043B\u044B UTF-32 \u043F\u043E\u043A\u0430 \u043D\u0435 \u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u044E\u0442\u0441\u044F; \u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043F\u0440\u0435\u043E\u0431\u0440\u0430\u0437\u0443\u0439\u0442\u0435 \u0432 UTF-8 \u0438\u043B\u0438 UTF-16 \u0441 BOM:' + file);
  }
  let encoding = 'utf8', bom = false, body = bytes;
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    encoding = bytes[0] === 0xff ? 'utf16le' : 'utf16be'; bom = true; body = bytes.subarray(2);
    if (body.length % 2) throw encodingError('\u0427\u0438\u0441\u043B\u043E \u0431\u0430\u0439\u0442 \u0444\u0430\u0439\u043B\u0430 UTF-16 \u043D\u0435\u043F\u043E\u043B\u043D\u043E\u0435; \u043E\u0442\u043A\u0440\u044B\u0442\u0438\u0435 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E \u0434\u043B\u044F \u0437\u0430\u0449\u0438\u0442\u044B \u0438\u0441\u0445\u043E\u0434\u043D\u043E\u0433\u043E \u0444\u0430\u0439\u043B\u0430:' + file);
  } else {
    if (isBinary(bytes)) throw Object.assign(new Error('\u042D\u0442\u043E \u0434\u0432\u043E\u0438\u0447\u043D\u044B\u0439 \u0444\u0430\u0439\u043B, MarkPilot \u043E\u0442\u043A\u0440\u044B\u0432\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u0442\u0435\u043A\u0441\u0442\u043E\u0432\u044B\u0435 \u0444\u0430\u0439\u043B\u044B:' + file), { code: 'MP_BINARY' });
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) { bom = true; body = bytes.subarray(3); }
  }
  let text;
  try {
    // BOM bytes were removed explicitly; another U+FEFF is real document content.
    text = new TextDecoder(encoding === 'utf8' ? 'utf-8' : encoding === 'utf16le' ? 'utf-16le' : 'utf-16be', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    throw encodingError('\u0424\u0430\u0439\u043B \u043D\u0435 \u044F\u0432\u043B\u044F\u0435\u0442\u0441\u044F \u043F\u043E\u043B\u043D\u044B\u043C \u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u043C ' + (encoding === 'utf8' ? 'UTF-8' : 'UTF-16') + ' \u0442\u0435\u043A\u0441\u0442; \u043E\u0442\u043A\u0440\u044B\u0442\u0438\u0435 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E \u0434\u043B\u044F \u0437\u0430\u0449\u0438\u0442\u044B \u0438\u0441\u0445\u043E\u0434\u043D\u043E\u0433\u043E \u0444\u0430\u0439\u043B\u0430:' + file);
  }
  const crlf = (text.match(/\r\n/g) || []).length, lf = (text.match(/\n/g) || []).length - crlf;
  const cr = (text.match(/\r/g) || []).length - crlf;
  const eol = crlf > 0 && crlf >= lf && crlf >= cr ? '\r\n' : cr > lf ? '\r' : '\n';
  return { text: text.replace(/\r\n?|\n/g, '\n'), bom, eol, encoding };
}

function encodeDocument(text, { bom = false, eol = '\n', encoding = 'utf8' } = {}) {
  if (!['utf8', 'utf16le', 'utf16be'].includes(encoding)) throw encodingError('\u041D\u0435\u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u043C\u0430\u044F \u043A\u043E\u0434\u0438\u0440\u043E\u0432\u043A\u0430 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F:' + encoding);
  // Buffer.from silently repairs invalid UTF-8 strings but can emit invalid UTF-16.
  // Refuse both, retaining the editor draft and previous disk bytes.
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw encodingError('\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u0442 \u043D\u0435\u043F\u043E\u043B\u043D\u044B\u0439 \u0441\u0438\u043C\u0432\u043E\u043B Unicode, \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E. \u0423\u0434\u0430\u043B\u0438\u0442\u0435 \u044D\u0442\u043E\u0442 \u0441\u0438\u043C\u0432\u043E\u043B \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0438\u043B\u0438 \u043E\u0442\u043C\u0435\u043D\u0438\u0442\u0435 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0432\u0432\u043E\u0434.');
    } else if (c >= 0xdc00 && c <= 0xdfff) throw encodingError('\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u0442 \u043D\u0435\u043F\u043E\u043B\u043D\u044B\u0439 \u0441\u0438\u043C\u0432\u043E\u043B Unicode, \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E. \u0423\u0434\u0430\u043B\u0438\u0442\u0435 \u044D\u0442\u043E\u0442 \u0441\u0438\u043C\u0432\u043E\u043B \u0438 \u043F\u043E\u0432\u0442\u043E\u0440\u0438\u0442\u0435 \u0438\u043B\u0438 \u043E\u0442\u043C\u0435\u043D\u0438\u0442\u0435 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0432\u0432\u043E\u0434.');
  }
  const lineBreak = ['\n', '\r\n', '\r'].includes(eol) ? eol : '\n';
  const value = (bom ? '\ufeff' : '') + text.replace(/\r\n?|\n/g, lineBreak);
  const bytes = Buffer.from(value, encoding === 'utf8' ? 'utf8' : 'utf16le');
  return encoding === 'utf16be' ? bytes.swap16() : bytes;
}

module.exports = { decodeDocument, encodeDocument };

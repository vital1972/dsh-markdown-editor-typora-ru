'use strict';
// Shared preflight runs before renderer IPC and again before native staging.
const LIMITS = Object.freeze({ imageBytes: 16 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, imageChars: 48 * 1024 * 1024, totalChars: 192 * 1024 * 1024 });
const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp', 'image/svg+xml': '.svg', 'image/avif': '.avif', 'image/x-icon': '.ico', 'image/tiff': '.tif' };
const ASSET_LIMITS = Object.freeze({ ...LIMITS, imageBytes: 32 * 1024 * 1024, imageChars: 96 * 1024 * 1024 });
function imageExtension(mime) { const key=String(mime || '').split(';')[0].trim().toLowerCase();return Object.hasOwn(extensions,key)?extensions[key]:null; }
function imageMimeForName(name) {
  const ext = /\.[^.\\/]+$/.exec(String(name || ''))?.[0].toLowerCase();
  const canonical = ext === '.jpeg' ? '.jpg' : ext === '.tiff' ? '.tif' : ext;
  return Object.keys(extensions).find(type => extensions[type] === canonical) || null;
}
const fail = message => { throw Object.assign(new Error(message), { code: 'MP_EXPORT_DATA_IMAGE' }); };
const whitespace = c => c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
function planImages(refs, limits, ceiling) {
  const cap = Object.fromEntries(Object.keys(ceiling).map(k => [k, Math.min(ceiling[k], limits[k] ?? ceiling[k])]));
  const plans = new Map(); let totalBytes = 0, totalChars = 0;
  for (const raw of refs || []) {
    const text = String(raw).trim();
    const src = text.startsWith('<') && text.endsWith('>') ? text.slice(1, -1) : text;
    if (!/^data:/i.test(src) || plans.has(src)) continue;
    if (src.length > cap.imageChars || src.length > cap.totalChars - totalChars) fail('\u041A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u044E\u0442 \u043B\u0438\u043C\u0438\u0442 \u044D\u043A\u0441\u043F\u043E\u0440\u0442\u0430');
    totalChars += src.length;
    const comma = src.indexOf(',');
    if (comma < 0 || comma > 256) fail('\u041D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u0430\u0434\u0440\u0435\u0441 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F');
    const meta = src.slice(5, comma).split(';'), mime = meta[0].toLowerCase(), ext = imageExtension(mime);
    if (!ext) fail('\u041D\u0435\u043F\u043E\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u043C\u044B\u0439 \u0442\u0438\u043F \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F: ' + mime);
    const base64 = meta.slice(1).some(p => p.toLowerCase() === 'base64'), body = src.slice(comma + 1);
    let bytes = 0;
    if (base64) {
      let symbols = 0, padding = 0;
      for (let i = 0; i < body.length; i++) {
        const c = body.charCodeAt(i);
        if (whitespace(c)) continue;
        if (c === 61) { if (++padding > 2) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u0430\u044F \u043A\u043E\u0434\u0438\u0440\u043E\u0432\u043A\u0430 base64 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F'); continue; }
        if (padding || !(c >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 43 || c === 47)) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u0430\u044F \u043A\u043E\u0434\u0438\u0440\u043E\u0432\u043A\u0430 base64 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F');
        symbols++;
      }
      if (symbols % 4 === 1 || padding && (symbols + padding) % 4 !== 0) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u0430\u044F \u0434\u043B\u0438\u043D\u0430 base64 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F');
      bytes = Math.floor(symbols * 6 / 8);
    } else {
      for (let i = 0; i < body.length; i++) {
        const c = body.charCodeAt(i);
        if (c === 37) { if (!/^[0-9a-f]{2}$/i.test(body.slice(i + 1, i + 3))) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u043E\u0435 \u043F\u0440\u043E\u0446\u0435\u043D\u0442\u043D\u043E\u0435 \u043A\u043E\u0434\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0433\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u044F'); i += 2; bytes++; }
        else if (c < 128) bytes++;
        else if (c < 2048) bytes += 2;
        else if (c >= 0xd800 && c <= 0xdbff) { const low = body.charCodeAt(++i); if (!(low >= 0xdc00 && low <= 0xdfff)) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0441\u0438\u043C\u0432\u043E\u043B \u0432\u043E \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u043C \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0438'); bytes += 4; }
        else if (c >= 0xdc00 && c <= 0xdfff) fail('\u041D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0441\u0438\u043C\u0432\u043E\u043B \u0432\u043E \u0432\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u043C \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0438');
        else bytes += 3;
      }
    }
    if (!bytes) fail('\u0412\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0435 \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435 \u043F\u0443\u0441\u0442\u043E');
    if (bytes > cap.imageBytes || bytes > cap.totalBytes - totalBytes) fail('\u0412\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u043E\u0435 \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435 \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u0435\u0442 \u043B\u0438\u043C\u0438\u0442 (\u043D\u0430 \u043E\u0434\u043D\u043E \u0438\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435 ' + cap.imageBytes / 1048576 + ' \u041C\u0411, \u0432\u0441\u0435\u0433\u043E ' + cap.totalBytes / 1048576 + ' MB）');
    totalBytes += bytes; plans.set(src, { src, body, base64, bytes, ext, mime });
  }
  return plans;
}
const planDataImages = (refs, limits = LIMITS) => planImages(refs, limits, LIMITS);
const planAssetDataImages = (refs, limits = ASSET_LIMITS) => planImages(refs, limits, ASSET_LIMITS);
module.exports = { LIMITS, ASSET_LIMITS, planDataImages, planAssetDataImages, imageExtension, imageMimeForName };

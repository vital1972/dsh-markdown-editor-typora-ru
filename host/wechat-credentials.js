'use strict';
/**
 * 微信公众号凭据的**宿主侧**保管（appid 明文、secret 用系统密钥库加密）。
 *
 * 口径：
 *  · 落盘文件 `wechat-credentials.json`（调用方给目录，主进程传 userData）：
 *      { version:1, appId:"wx…", secret: { mode:"safe-storage", data:"<base64>" },
 *        updatedAt:"ISO" }
 *  · **绝不明文存 secret**：`safeStorage.isEncryptionAvailable()` 为假时**拒绝保存**并把原因
 *    如实回报（宁可存不住，也不把 secret 摊在磁盘上）。
 *  · 返回值里**永远不带 secret**（status 只给 appId / 是否已配置 / 存储方式），
 *    主进程日志也不打印 secret（见 main.js 的 wxLog 只记 appId 与长度以外的元信息）。
 *  · 清除 = 删除文件 + 清内存；失败如实回报（不静默）。
 *  · 文件损坏/无法解密 ⇒ 视为"未配置"，并把原因带出去（用户能据此重新填）。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'wechat-credentials.json';
const APP_ID_RE = /^wx[0-9a-zA-Z]{8,40}$/;

function normalizeAppId(value) {
  const s = String(value == null ? '' : value).trim();
  return APP_ID_RE.test(s) ? s : null;
}
function normalizeSecret(value) {
  // 微信 AppSecret 是 32 位；容许宽松一点（大小写字母+数字），但拒绝空白/路径/控制字符。
  const s = String(value == null ? '' : value).trim();
  return /^[0-9a-zA-Z]{16,64}$/.test(s) ? s : null;
}

function createWechatCredentials({ dir, safeStorage, fileName = FILE_NAME } = {}) {
  if (!dir) throw new Error('\u041E\u0442\u0441\u0443\u0442\u0441\u0442\u0432\u0443\u0435\u0442 \u043A\u0430\u0442\u0430\u043B\u043E\u0433 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445');
  const file = path.join(dir, fileName);
  let memory = null;          // { appId, secret } —— 进程内缓存，避免每次上传都解密
  let lastError = null;

  const keystore = () => {
    try { return !!(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()); }
    catch { return false; }
  };

  function readRaw() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      lastError = { code: 'MP_WX_STORE_READ', error: `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C \u0444\u0430\u0439\u043B \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 WeChat:${String(error && error.message || error)}` };
      return null;
    }
    try { return JSON.parse(text); } catch {
      lastError = { code: 'MP_WX_STORE_CORRUPT', error: '\u0424\u0430\u0439\u043B \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 WeChat \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0451\u043D; \u0437\u0430\u043F\u043E\u043B\u043D\u0438\u0442\u0435 \u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u0437\u0430\u043D\u043E\u0432\u043E' };
      return null;
    }
  }

  function writeRaw(payload) {
    const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不影响结果 */ }
    }
  }

  /** 读回可用凭据（内部用）。失败返回 { ok:false, code, error }，**不抛**。 */
  function read() {
    if (memory && memory.appId && memory.secret) return { ok: true, appId: memory.appId, secret: memory.secret };
    lastError = null;
    const raw = readRaw();
    if (!raw) {
      return lastError || { ok: false, code: 'MP_WX_NOT_CONFIGURED', error: 'appid / secret \u043E\u0444\u0438\u0446\u0438\u0430\u043B\u044C\u043D\u043E\u0433\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 WeChat \u0435\u0449\u0451 \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u044B' };
    }
    const appId = normalizeAppId(raw.appId);
    if (!appId) {
      lastError = { code: 'MP_WX_STORE_CORRUPT', error: 'appid \u0432 \u0444\u0430\u0439\u043B\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 WeChat \u043D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C; \u0437\u0430\u043F\u043E\u043B\u043D\u0438\u0442\u0435 \u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u0437\u0430\u043D\u043E\u0432\u043E' };
      return lastError;
    }
    const box = raw.secret;
    if (!box || box.mode !== 'safe-storage' || typeof box.data !== 'string' || !box.data) {
      lastError = { code: 'MP_WX_STORE_CORRUPT', error: '\u0412 \u0444\u0430\u0439\u043B\u0435 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445 WeChat \u043D\u0435\u0442 \u043F\u0440\u0438\u0433\u043E\u0434\u043D\u043E\u0433\u043E secret (\u043E\u043D \u043D\u0435 \u0434\u043E\u043B\u0436\u0435\u043D \u0445\u0440\u0430\u043D\u0438\u0442\u044C\u0441\u044F \u0432 \u043E\u0442\u043A\u0440\u044B\u0442\u043E\u043C \u0432\u0438\u0434\u0435) \u2014 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u0435\u0433\u043E \u0437\u0430\u043D\u043E\u0432\u043E \u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435' };
      return lastError;
    }
    if (!keystore()) {
      return { ok: false, code: 'MP_WX_NO_KEYSTORE', error: '\u0421\u0438\u0441\u0442\u0435\u043C\u043D\u043E\u0435 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043A\u043B\u044E\u0447\u0435\u0439 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E; \u043D\u0435 \u0443\u0434\u0430\u0451\u0442\u0441\u044F \u0440\u0430\u0441\u0448\u0438\u0444\u0440\u043E\u0432\u0430\u0442\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0439 secret WeChat' };
    }
    let secret = '';
    try {
      secret = safeStorage.decryptString(Buffer.from(box.data, 'base64'));
    } catch (error) {
      return { ok: false, code: 'MP_WX_DECRYPT', error: '\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0440\u0430\u0441\u0448\u0438\u0444\u0440\u043E\u0432\u0430\u0442\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D\u043D\u044B\u0439 secret WeChat (\u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E, \u0441\u043C\u0435\u043D\u0451\u043D \u0441\u0438\u0441\u0442\u0435\u043C\u043D\u044B\u0439 \u0430\u043A\u043A\u0430\u0443\u043D\u0442 \u0438\u043B\u0438 \u0441\u0431\u0440\u043E\u0448\u0435\u043D\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043A\u043B\u044E\u0447\u0435\u0439) \u2014 \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u0435\u0433\u043E \u0437\u0430\u043D\u043E\u0432\u043E' };
    }
    if (!normalizeSecret(secret)) {
      return { ok: false, code: 'MP_WX_STORE_CORRUPT', error: '\u0420\u0430\u0441\u0448\u0438\u0444\u0440\u043E\u0432\u0430\u043D\u043D\u044B\u0439 secret \u043D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C; \u0437\u0430\u043F\u043E\u043B\u043D\u0438\u0442\u0435 \u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u0437\u0430\u043D\u043E\u0432\u043E' };
    }
    memory = { appId, secret };
    return { ok: true, appId, secret };
  }

  /** 对外只读状态：**不含 secret**。 */
  function status() {
    const ok = read();
    return {
      configured: ok.ok === true,
      appId: ok.ok ? ok.appId : null,
      secretStored: ok.ok === true || ok.code === 'MP_WX_NO_KEYSTORE' || ok.code === 'MP_WX_DECRYPT',
      secretMode: ok.ok ? 'safe-storage' : (ok.code === 'MP_WX_NOT_CONFIGURED' ? 'none' : 'unreadable'),
      keystore: keystore(),
      file,
      problem: ok.ok ? null : { code: ok.code, error: ok.error },
    };
  }

  function save({ appId, secret } = {}) {
    const id = normalizeAppId(appId);
    if (!id) return { ok: false, code: 'MP_WX_BAD_APPID', error: 'appid, \u043F\u043E\u0445\u043E\u0436\u0435, \u043D\u0435\u0432\u0435\u0440\u043D\u044B\u0439: \u043E\u043D \u0434\u043E\u043B\u0436\u0435\u043D \u043D\u0430\u0447\u0438\u043D\u0430\u0442\u044C\u0441\u044F \u0441 wx, \u0434\u0430\u043B\u0435\u0435 \u0431\u0443\u043A\u0432\u044B \u0438 \u0446\u0438\u0444\u0440\u044B (\u0441\u043A\u043E\u043F\u0438\u0440\u0443\u0439\u0442\u0435 \u0432 \u043F\u0430\u043D\u0435\u043B\u0438 \u043E\u0444\u0438\u0446\u0438\u0430\u043B\u044C\u043D\u043E\u0433\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 WeChat: \u00AB\u0420\u0430\u0437\u0440\u0430\u0431\u043E\u0442\u043A\u0430 \u2192 \u041E\u0441\u043D\u043E\u0432\u043D\u0430\u044F \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u044F\u00BB)' };
    const key = normalizeSecret(secret);
    if (!key) return { ok: false, code: 'MP_WX_BAD_SECRET', error: 'AppSecret, \u043F\u043E\u0445\u043E\u0436\u0435, \u043D\u0435\u0432\u0435\u0440\u043D\u044B\u0439: \u0434\u043E\u043B\u0436\u043D\u043E \u0431\u044B\u0442\u044C 32 \u0431\u0443\u043A\u0432\u044B \u0438\u043B\u0438 \u0446\u0438\u0444\u0440\u044B (\u0432 \u043F\u0430\u043D\u0435\u043B\u0438 \u043E\u0444\u0438\u0446\u0438\u0430\u043B\u044C\u043D\u043E\u0433\u043E \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430 WeChat \u0435\u0433\u043E \u043C\u043E\u0436\u043D\u043E \u043F\u043E\u0441\u043C\u043E\u0442\u0440\u0435\u0442\u044C/\u0441\u0431\u0440\u043E\u0441\u0438\u0442\u044C)' };
    if (!keystore()) {
      return { ok: false, code: 'MP_WX_NO_KEYSTORE', error: '\u0421\u0438\u0441\u0442\u0435\u043C\u043D\u043E\u0435 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043A\u043B\u044E\u0447\u0435\u0439 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u043D\u043E, \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 AppSecret \u0432 \u043E\u0442\u043A\u0440\u044B\u0442\u043E\u043C \u0432\u0438\u0434\u0435 \u043E\u0442\u043A\u043B\u043E\u043D\u0435\u043D\u043E. \u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0432\u043A\u043B\u044E\u0447\u0438\u0442\u0435 \u0432 \u0441\u0438\u0441\u0442\u0435\u043C\u0435 \u0437\u0430\u0449\u0438\u0442\u0443 \u0443\u0447\u0451\u0442\u043D\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445, \u0437\u0430\u0442\u0435\u043C \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u0439\u0442\u0435.' };
    }
    let data;
    try { data = safeStorage.encryptString(key).toString('base64'); }
    catch (error) { return { ok: false, code: 'MP_WX_ENCRYPT', error: `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u0448\u0438\u0444\u0440\u043E\u0432\u0430\u0442\u044C AppSecret:${String(error && error.message || error)}` }; }
    const payload = { version: 1, appId: id, secret: { mode: 'safe-storage', data }, updatedAt: new Date().toISOString() };
    try { writeRaw(payload); }
    catch (error) { return { ok: false, code: 'MP_WX_STORE_WRITE', error: `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u043F\u0438\u0441\u0430\u0442\u044C \u0443\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435 WeChat:${String(error && error.message || error)}` }; }
    memory = { appId: id, secret: key };
    lastError = null;
    return { ok: true, appId: id, secretStored: true, secretMode: 'safe-storage' };
  }

  /** 取消配置：删文件 + 清内存（失败如实回报）。 */
  function clear() {
    memory = null;
    lastError = null;
    try {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    } catch (error) {
      return { ok: false, code: 'MP_WX_STORE_CLEAR', error: `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0443\u0434\u0430\u043B\u0438\u0442\u044C \u0443\u0447\u0451\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435 WeChat:${String(error && error.message || error)}` };
    }
    return { ok: true, removed: true };
  }

  return { file, status, save, clear, read, normalizeAppId, normalizeSecret, keystore };
}

module.exports = { createWechatCredentials, FILE_NAME, APP_ID_RE, normalizeAppId, normalizeSecret };

// Шлюз записи MarkPilot: какие записи разрешены, пока в диалоге есть цитата
// файла («Ссылка только для чтения»).
//
// Исходное поведение (2.1.17) блокировало ЛЮБОЙ инструмент записи на весь
// диалог, включая создание посторонних файлов в другой папке. Здесь область
// блокировки настраивается:
//
//   lockScope: 'document'  — под защитой только сам цитируемый файл (по умолчанию);
//              'workspace' — защищена папка цитируемого файла;
//              'all'       — защищён весь диск (прежнее поведение).
//   allowOffice: boolean   — разрешать ли запись через Office-инструменты
//                            (office_open/office_edit/office_save/…), true по умолчанию.
//   allowOtherExtensions:  — false разрешает текстовую запись только в Markdown-файлы.
//                            true (по умолчанию) — в любые расширения.
//
// Инструменты без адреса файла (pwsh, bash, run_code, workflow, terminal_send)
// по-прежнему запрещены, пока действует цитата: скрипт может изменить что
// угодно, и проверить его цель нельзя.

import { dirname, isAbsolute, normalize, relative, sep } from 'node:path';

export const DEFAULT_LOCK_SETTINGS = Object.freeze({
  lockScope: 'document',
  allowOffice: true,
  allowOtherExtensions: true,
});

const SCOPES = new Set(['document', 'workspace', 'all']);
const MARKDOWN_EXTENSION = /\.(?:md|markdown|mdown|mkd)$/i;

/** Скриптовые инструменты: адреса файла нет, поэтому проверять нечего. */
export const PATHLESS_EXECUTION = new Set(['pwsh', 'bash', 'run_code', 'workflow', 'terminal_send']);

/** Инструменты, которые вообще могут писать (остальные разрешены раньше). */
export const MUTATION_TOOLS = new Set([
  'write', 'edit', 'markdown', 'str_replace_editor',
  'office_open', 'office_edit', 'office_save', 'office_close',
]);

let settings = { ...DEFAULT_LOCK_SETTINGS };

/** Настройки шлюза; применяются к следующей же проверке. */
export function configureReferenceLock(patch = {}) {
  if (!patch || typeof patch !== 'object') return { ...settings };
  if (SCOPES.has(patch.lockScope)) settings.lockScope = patch.lockScope;
  if (typeof patch.allowOffice === 'boolean') settings.allowOffice = patch.allowOffice;
  if (typeof patch.allowOtherExtensions === 'boolean') settings.allowOtherExtensions = patch.allowOtherExtensions;
  return { ...settings };
}

export function referenceLockSettings() {
  return { ...settings };
}

export function isOfficeTool(name) {
  return typeof name === 'string' && name.startsWith('office_');
}

export function isMutationTool(name) {
  return MUTATION_TOOLS.has(name) || isOfficeTool(name);
}

/** Нормализация для сравнения путей: Windows — без регистра. */
export function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = normalize(a);
  const right = normalize(b);
  if (process.platform === 'win32') return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

/** true, если target лежит внутри папки quoted (не сама папка и не вложенный «..»). */
export function insideDirectory(quotedPath, target) {
  if (typeof quotedPath !== 'string' || typeof target !== 'string') return false;
  let rel;
  try { rel = relative(dirname(quotedPath), normalize(target)); }
  catch { return false; }
  if (!rel || rel === '') return false;
  const first = rel.split(/[\\/]/u)[0];
  return first !== '..' && !isAbsolute(rel);
}

/** Пути, которые инструмент собирается изменить, насколько они вообще указаны. */
export function mutationTargets(exec) {
  const args = exec?.arguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  const paths = [];
  const take = value => {
    if (typeof value === 'string' && value.trim() && !paths.includes(value)) paths.push(value);
  };
  const name = exec.name;
  if (isOfficeTool(name)) {
    take(args.doc);
    take(args.path);
    take(args.file_path);
    take(args.input);
    return paths;
  }
  if (name === 'write' || name === 'edit') take(args.file_path);
  else if (name === 'markdown') take(args.path);
  else if (name === 'str_replace_editor') take(args.path);
  return paths;
}

/**
 * Решение шлюза для одной попытки изменения.
 * Возвращает { decision: 'allow' } либо { decision: 'deny', kind, detail, attempted }.
 * kind: 'quoted' | 'workspace' | 'all' | 'office' | 'extension' | 'script' | 'pathless'.
 */
export function decideMutation({ quotedPath, exec } = {}) {
  const quoted = typeof quotedPath === 'string' && quotedPath ? quotedPath : null;
  const name = exec?.name;
  const targets = mutationTargets(exec);
  const attempted = targets.length ? targets.join(', ') : '';
  const lock = settings;

  if (PATHLESS_EXECUTION.has(name)) {
    return {
      decision: 'deny', kind: 'script', attempted,
      detail: 'У инструмента нет адреса файла, поэтому нельзя доказать, что он не тронет ' + (quoted || 'цитируемый файл') + '.',
    };
  }
  if (!MUTATION_TOOLS.has(name) && !isOfficeTool(name)) {
    return { decision: 'allow' };
  }
  if (isOfficeTool(name) && !lock.allowOffice) {
    return {
      decision: 'deny', kind: 'office', attempted,
      detail: 'Запись через Office-инструменты запрещена настройкой allowOffice: false.',
    };
  }
  if (lock.lockScope === 'all') {
    return {
      decision: 'deny', kind: 'all', attempted,
      detail: 'Настройка lockScope: all блокирует запись во все файлы, пока действует ссылка.',
    };
  }
  if (!targets.length) {
    return {
      decision: 'deny', kind: 'pathless', attempted,
      detail: 'Инструмент не указал файл, который собирается изменить.',
    };
  }
  for (const target of targets) {
    if (quoted && samePath(target, quoted)) return { decision: 'deny', kind: 'quoted', attempted, detail: '' };
    if (quoted && lock.lockScope === 'workspace' && insideDirectory(quoted, target)) {
      return {
        decision: 'deny', kind: 'workspace', attempted,
        detail: 'Файл находится в той же папке, что и «' + quoted + '» (настройка lockScope: workspace).',
      };
    }
    if (!isOfficeTool(name) && !lock.allowOtherExtensions && !MARKDOWN_EXTENSION.test(target)) {
      return {
        decision: 'deny', kind: 'extension', attempted,
        detail: 'Настройка allowOtherExtensions: false разрешает запись только в Markdown-файлы (.md, .markdown, .mdown, .mkd).',
      };
    }
  }
  return { decision: 'allow' };
}

/**
 * Текст отказа. Всегда говорит: какой файл под защитой, куда была попытка,
 * почему отказано и как снять блокировку. Цитата цитируемого файла остаётся
 * понятной для прежних подсказок (scopeNotice), поэтому kind 'quoted' сюда не
 * попадает: для него вызывающий передаёт прежнее сообщение.
 */
export function lockDenialMessage({ quotedPath, decision, attempted }) {
  const lines = [];
  lines.push('MarkPilot заблокировал эту операцию инструмента.');
  lines.push('Файл под защитой:' + (quotedPath || 'цитата MarkPilot'));
  if (attempted) lines.push('Попытка записи:' + attempted);
  if (decision?.detail) lines.push('Причина: ' + decision.detail);
  lines.push('Как снять блокировку: нажмите «Разблокировать запись» на панели MarkPilot; ответ «изменить» разрешит запись только в файл под защитой; закрытие вкладки или снятие цитаты тоже снимает блокировку.');
  return lines.join('\n');
}

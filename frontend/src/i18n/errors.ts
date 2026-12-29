import { ApiError } from '../contract/classroomClient';

type Translate = (key: string, options?: Record<string, unknown>) => string;

// Codes that have their own sentence in common:errors; anything else falls back by HTTP status.
const COMMON_CODES = new Set([
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_TOKEN_INVALID',
  'ACCOUNT_DATA_TAKEN',
  'USERNAME_TAKEN',
  'EMAIL_TAKEN',
  'ACCOUNT_PENDING_VERIFICATION',
  'ACCOUNT_ROLE_FORBIDDEN',
  // 我的練習：每日上限（429）、找不到題目、平台連線不能用
  'PRACTICE_DAILY_LIMIT',
  'PRACTICE_TOPIC_NOT_FOUND',
  'PRACTICE_UNAVAILABLE',
  // 個人題庫：撞到另一題、題目不存在或是別人的
  'TEACHER_BANK_DUPLICATE',
  'TEACHER_BANK_ITEM_NOT_FOUND',
  // 先試一次：老師沒有可用的 AI 連線
  'TRIAL_UNAVAILABLE',
  // 自動翻譯
  'TRANSLATION_IN_PROGRESS',
  'TRANSLATION_LOCKED',
  'TRANSLATION_SOURCE_CHANGED',
  'TRANSLATION_TOO_LONG',
  'TRANSLATION_UNAVAILABLE',
  'LOGIN_REQUIRED',
  // A stale tab (another login, a dev reload) loses its CSRF token; a reload fixes it.
  'SESSION_CSRF_REQUIRED',
  'RATE_LIMITED',
  'GUEST_EXPIRED',
  'GUEST_JOIN_DISABLED',
]);

const SOLO_CODES = new Set([
  'SOLO_ATTEMPT_NOT_FOUND',
  'ACTIVITY_NOT_OPEN',
  'ACTIVITY_ENDED',
  'SOLO_ACTION_UNAVAILABLE',
  'SOLO_REVISE_HINT_INVALID',
  'SOLO_SUMMARY_STALE',
  'SOLO_MESSAGE_LIMIT',
  'SOLO_STEP_NOT_READY',
]);

// 給學生看的資料：上傳與加連結時的錯誤（materials:errors）
const MATERIAL_CODES = new Set([
  'MATERIAL_BUSY',
  'MATERIAL_FILE_TOO_LARGE',
  'MATERIAL_FILE_TYPE',
  'MATERIAL_LINK_BLOCKED',
  'MATERIAL_LINK_INVALID',
  'MATERIAL_LINK_UNREADABLE',
  'MATERIAL_LINK_UNSUPPORTED',
  'MATERIAL_NOT_FOUND',
  'MATERIAL_PDF_UNREADABLE',
  'MATERIAL_SELECTION_INVALID',
]);

/** New pages translate errors by code and status only; a backend sentence (often Chinese) is never shown. */
export function errorMessage(t: Translate, error: unknown, namespace = 'common'): string {
  if (!(error instanceof ApiError)) return t('common:errors.generic');
  // Status 0: the request never got an answer.
  if (error.status === 0) return t('common:errors.network');
  // 錯誤碼有自己的句子就用它；429 的通用說法只是沒有句子時的退路
  if (typeof error.detail === 'string' && COMMON_CODES.has(error.detail)) return t(`common:errors.${error.detail}`);
  if (error.status === 429) return t('common:errors.RATE_LIMITED');
  if (typeof error.detail === 'string' && namespace === 'solo' && SOLO_CODES.has(error.detail)) return t(`solo:errors.${error.detail}`);
  if (typeof error.detail === 'string' && namespace === 'materials' && MATERIAL_CODES.has(error.detail)) return t(`materials:errors.${error.detail}`);
  if (error.status === 422) return t('common:errors.invalidInput');
  if (error.status >= 500) return t('common:errors.server');
  return t('common:errors.generic');
}

export function errorCode(error: unknown): string | null {
  return error instanceof ApiError && typeof error.detail === 'string' ? error.detail : null;
}

// 樣式基準用的固定 API 回應。型別直接取自產生的 schema（satisfies），欄位缺了或多了 typecheck 會擋，
// 形狀才會跟後端一致。時間一律從 NOW 推算，NOW 也是頁面裡被固定住的時鐘（style-baseline.spec.ts）。
import type { components } from '../../src/contract/classroomTypes'

type S = components['schemas']

export const NOW = new Date('2026-11-05T10:00:00+08:00')
const now = Math.floor(NOW.getTime() / 1000)
const HOUR = 3600
const DAY = 24 * HOUR

export const account = {
  id: 'u-1', username: '林小華', email: 'student@example.org', email_masked: 's***@example.org', verified: true,
  authority_state: 'FULL_PRODUCT', csrf_token: 'csrf-baseline', points: 0, achievements: [], locale: 'zh-Hant',
  kind: 'registered', account_role: 'student', is_admin: false, display_name: '林小華',
} satisfies S['AccountView']

// 帳號只有一個角色：老師頁要用老師帳號才看得到，學生帳號會看到跨角色說明頁
export const teacherAccount = {
  ...account, id: 'u-2', username: '王思齊', email: 'teacher@example.org', email_masked: 't***@example.org', account_role: 'teacher', display_name: '王思齊',
} satisfies S['AccountView']

export const unverifiedAccount = {
  ...account, verified: false, authority_state: 'EMAIL_VERIFICATION',
  verification_delivery: { delivery_state: 'sent', expires_at: now + DAY, mail_id: 'mail-1' },
} satisfies S['AccountView']

const verificationStatus = {
  authority_state: 'EMAIL_VERIFICATION', email_masked: 's***@example.org', verified: false,
  delivery: { state: 'sent', sent_at: now - 120, delivered_at: now - 110, attempts: 1 },
} satisfies S['VerificationStatusView']

const scenario = '一輛失控的電車正駛向五名工人。你站在轉轍器旁，拉下拉桿，電車會轉向另一條軌道，那裡有一名工人。'

const teacherCard = (id: string, title: string, status: S['ActivityTeacherCard']['status'], extra: Partial<S['ActivityTeacherCard']> = {}) => ({
  id, title, status, has_unpublished_changes: false, locked: status !== 'draft',
  starts_at: status === 'draft' ? null : status === 'scheduled' ? now + DAY : now - 2 * HOUR,
  ends_at: status === 'draft' ? null : status === 'ended' ? now - HOUR : now + 3 * DAY,
  available_actions: status === 'draft' ? ['update', 'publish', 'copy', 'delete']
    : status === 'scheduled' ? ['update_details', 'start_now', 'copy', 'delete']
      : status === 'open' ? ['update_details', 'end_now', 'copy'] : ['copy'],
  ...extra,
}) satisfies S['ActivityTeacherCard']

const teacherCards = [
  teacherCard('a-open', '第三週倫理討論', 'open'),
  teacherCard('a-scheduled', '第四週：天橋難題', 'scheduled'),
  teacherCard('a-draft', '第五週草稿', 'draft'),
  teacherCard('a-ended', '第二週：說謊可以嗎', 'ended'),
]

const studentCard = ({ id, title, status, starts_at, ends_at }: S['ActivityTeacherCard']) =>
  ({ id, title, status: status === 'draft' ? 'scheduled' : status, starts_at: starts_at ?? now, ends_at: ends_at ?? now + 3 * DAY, progress: 'not_started' }) satisfies S['ActivityStudentCard']

const studentCards = teacherCards.filter(card => card.status !== 'draft').map(studentCard)

const courseLists = {
  teaching: [
    { id: 'c-1', name: '哲學導論', teacher_name: '林小華', code: '3CKTGE7Q', code_enabled: true, student_count: 35, activity_count: 4, open_activity_count: 1, last_activity_created_at: null },
    { id: 'c-2', name: '科技系統與社會發展 A', teacher_name: '林小華', code: 'K7M2QX9P', code_enabled: false, student_count: 0, activity_count: 0, open_activity_count: 0, last_activity_created_at: null },
  ],
  learning: [
    { id: 'c-1', name: '哲學導論', teacher_name: '王思齊', open_activity_count: 1, highlight: studentCards[0] },
    { id: 'c-3', name: '倫理學專題', teacher_name: '陳雅婷', open_activity_count: 0, highlight: studentCards[1] },
    { id: 'c-4', name: '邏輯與批判思考', teacher_name: '張家豪', open_activity_count: 0, highlight: null },
  ],
} satisfies S['CourseLists']

const teacherCourse = {
  id: 'c-1', role: 'teacher', name: '哲學導論', teacher_name: '林小華', code: '3CKTGE7Q', code_enabled: true,
  intro: '從經典思想實驗出發，練習說清楚自己的立場與理由。', goals: '能分辨後果與義務的考量。',
  student_count: 35, activity_count: 4, available_actions: ['update', 'rotate_code', 'disable_code', 'create_activity'],
  allow_guest: true,
} satisfies S['CourseTeacherView']

const studentCourse = {
  id: 'c-1', role: 'student', name: '哲學導論', teacher_name: '王思齊', code: '3CKTGE7Q', display_name: '小華',
  intro: '從經典思想實驗出發，練習說清楚自己的立場與理由。',
} satisfies S['CourseStudentView']

const activityView = (card: S['ActivityTeacherCard']) => ({
  id: card.id, course_id: 'c-1', status: card.status, locked: card.locked, revision: card.status === 'draft' ? null : 1,
  has_unpublished_changes: false, draft_version: 'v1', starts_at: card.starts_at, ends_at: card.ends_at, available_actions: card.available_actions,
  draft: { title: card.title, scenario: '一輛失控的電車正駛向五名工人。', starts_at: card.starts_at, ends_at: card.ends_at ?? now + 3 * DAY },
  expansion: null,
}) satisfies S['ActivityTeacherView']

const joinPreview = {
  course_id: 'c-1', name: '哲學導論', teacher_name: '王思齊', default_display_name: '林小華',
  already_enrolled: false, open_activity_title: '第三週倫理討論', allow_guest: true,
} satisfies S['JoinPreview']

const activityJoinPreview = {
  activity_id: 'a-open', title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論', teacher_name: '王思齊',
  status: 'open', starts_at: now - 2 * HOUR, ends_at: now + 3 * DAY,
  default_display_name: '林小華', already_enrolled: false, allow_guest: true, progress: 'not_started',
} satisfies S['ActivityJoinPreview']

const attemptId = 'attempt-1'

const soloActivity = {
  activity_id: 'a-open', title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論', status: 'open',
  starts_at: now - DAY, ends_at: now + 3 * DAY,
  attempt: {
    id: attemptId, state: 'in_dialogue', scenario_index: 0, current_turn: 2, review_status: 'not_started',
    progress: [{ index: 0, status: 'in_dialogue' }],
  },
  practice: false,
} satisfies S['SoloActivityView']

const attempt = {
  id: attemptId, activity_id: 'a-open', activity_title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論',
  display_name: '小華', state: 'in_dialogue', scenario_index: 0, revising: false,
  scenarios: [{
    index: 0, id: 's-1', text: scenario, change: null, answer: '五個人比一個人多，救多數人比較好。',
    status: 'in_progress', confirmed_summary: null,
  }],
  messages: [
    { id: 'm-1', role: 'student', text: '五個人比一個人多，救多數人比較好。', scenario_index: 0, created_at: now - 300, move: null, revise_hint: null, final_feedback: false, after_summary: false, locale: 'zh-Hant' },
    { id: 'm-2', role: 'tutor', text: '你提到「多數」。如果那一名工人是你認識的人，你的判斷會改變嗎？', scenario_index: 0, created_at: now - 280, move: 'probe', revise_hint: null, final_feedback: false, after_summary: false, locale: null },
    { id: 'm-3', role: 'student', text: '會猶豫，但我覺得道理上還是應該拉。', scenario_index: 0, created_at: now - 120, move: null, revise_hint: null, final_feedback: false, after_summary: false, locale: 'zh-Hant' },
    { id: 'm-4', role: 'tutor', text: '「道理上」和「實際上」之間的落差，你覺得是什麼造成的？', scenario_index: 0, created_at: now - 100, move: 'clarify', revise_hint: null, final_feedback: false, after_summary: false, locale: null },
  ],
  candidate_summary: null, rejected_summary: null, summary_digest: null, principle_hint: null, notice: null,
  final_summary: null, final_digest: null, final_status: null, final_revised: false, next_scenario_failed: false, writing_next_scenario: false, after_summary_capped: false,
  available_actions: ['send_message'], voice_available: false,
} satisfies S['SoloAttemptView']

const progress = {
  activity_id: 'a-open', course_id: 'c-1', course_name: '哲學導論', title: '第三週倫理討論', status: 'open',
  ends_at: now + 3 * DAY, generated_at: now,
  summary: { enrolled: 4, started: 3, done: 1, attention: 1 },
  students: [
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-1', display_name: '小華', kind: 'registered', guest_number: null, final_status: null, overall: 'done', review_status: 'in_progress', attention: false, last_activity_at: now - 600,
      cells: [{ status: 'confirmed', turns: 4 }, { status: 'confirmed', turns: 3 }] },
    { metrics: null, marks: ['danger_tendency'], mark_message_ids: ['m-2'], enrollment_id: 'e-2', display_name: '阿明', kind: 'registered', guest_number: null, final_status: null, overall: 'in_progress', review_status: 'not_started', attention: true, last_activity_at: now - 1800,
      cells: [{ status: 'confirming', turns: 6 }] },
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-3', display_name: '佳穎', kind: 'registered', guest_number: null, final_status: null, overall: 'in_progress', review_status: 'not_started', attention: false, last_activity_at: now - 60,
      cells: [{ status: 'confirmed', turns: 2 }, { status: 'in_dialogue', turns: 1 }] },
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-4', display_name: '志豪', kind: 'registered', guest_number: null, final_status: null, overall: 'not_started', review_status: 'not_started', attention: false, last_activity_at: null,
      cells: [] },
  ],
} satisfies S['SoloActivityProgressView']

const decisionFactors = {
  activity_id: 'a-ended', revision_id: 'rev-1', taxonomy_source: 'catalog', taxonomy_version: '2',
  factors: [{ factor_id: 'welfare', factor_label: null }, { factor_id: 'trust', factor_label: null }],
  stance_space: [{ stance_id: 's1', stance_label: '可以' }, { stance_id: 's2', stance_label: '不可以' }, { stance_id: 's3', stance_label: '看情況' }],
  stances: [
    { stance_id: 's1', stance_label: '可以', student_count: 1, classified_count: 1, factors: [{ factor_id: 'welfare', factor_label: null, student_count: 1 }] },
    { stance_id: 's2', stance_label: '不可以', student_count: 1, classified_count: 1, factors: [{ factor_id: 'trust', factor_label: null, student_count: 1 }] },
  ],
  students: [
    { enrollment_id: 'e-1', display_name: '小華', scenarios: [{ scenario_index: 0, current_position: '可以說善意的謊', stance_id: 's1', stance_label: '可以', evidence_status: 'classified',
      factors: [{ factor_id: 'welfare', factor_label: null, sources: [{ message_id: 'm-1', quote: '讓他好過一點比較重要', start: 0, end: 10, method: 'tutor' }] }] }] },
    { enrollment_id: 'e-3', display_name: '佳穎', scenarios: [{ scenario_index: 0, current_position: '不可以說謊', stance_id: 's2', stance_label: '不可以', evidence_status: 'classified',
      factors: [{ factor_id: 'trust', factor_label: null, sources: [{ message_id: 'm-3', quote: '答應過就不能說謊', start: 0, end: 8, method: 'tutor' }] }] }] },
  ],
} satisfies S['DecisionFactorsView']

const endedActivity = {
  id: 'a-ended', course_id: 'c-1', status: 'ended', locked: true, has_unpublished_changes: false, revision: 1, draft_version: 'v1',
  draft: { title: '第二週：說謊可以嗎', scenario: '朋友問你一件會讓他難過的事。你會說實話嗎？', ends_at: now - HOUR },
  expansion: {
    stances: [{ id: 's1', label: '可以', description: '善意的謊可以接受。' }, { id: 's2', label: '不可以', description: '說謊破壞信任。' }, { id: 's3', label: '看情況', description: '看後果。' }],
    tutor_goal: '分辨善意與誠實。', probe_hints: ['如果他之後發現了呢？'], reasons: [],
  },
  starts_at: now - 7 * DAY, ends_at: now - HOUR, available_actions: ['copy', 'delete'],
} satisfies S['ActivityTeacherView']

/** `GET <path?query>` → body。沒列到的請求一律回 404，並記在基準輸出的 unmocked 裡。 */
export function classroomRoutes(options: { signedIn: boolean; verified?: boolean; role?: 'student' | 'teacher' }): Record<string, unknown> {
  const me = options.verified === false ? unverifiedAccount : options.role === 'teacher' ? teacherAccount : account
  const routes: Record<string, unknown> = {
    'GET /courses': courseLists,
    'GET /courses/c-1?role=teacher': teacherCourse,
    'GET /courses/c-1?role=student': studentCourse,
    'GET /courses/c-1/activities?role=teacher': { role: 'teacher', items: teacherCards } satisfies S['ActivityTeacherList'],
    'GET /courses/c-1/activities?role=student': { role: 'student', items: studentCards } satisfies S['ActivityStudentList'],
    'GET /course-join/preview?code=3CKTGE7Q': joinPreview,
    'GET /activities/a-open/join-preview': activityJoinPreview,
    'GET /solo/activities/a-open': soloActivity,
    [`GET /solo/attempts/${attemptId}`]: attempt,
    'GET /solo/activities/a-open/progress': progress,
    'GET /solo/activities/a-ended/decision-factors': decisionFactors,
    'GET /activities/a-ended': endedActivity,
    'GET /auth/verification-status': verificationStatus,
    'GET /solo/activities/a-ended/progress': { ...progress, activity_id: 'a-ended', title: '第二週：說謊可以嗎', status: 'ended', ends_at: now - HOUR },
    'GET /classrooms': [] satisfies S['RoomSummary'][],
    // 開發控制台只在 debug_mode 為 true 時出現；基準照正式環境的樣子關掉
    // 多人模式：e2e 照舊在開著的情況下跑分組課頁（正式環境預設關閉，由單元測試涵蓋）
    'GET /public-config': { debug_mode: false, google_cse_id: '', search_scope: '', search_state: 'disabled', features: { group_mode: true, voice_mode: false, desktop_pet: false } } satisfies S['PublicConfigView'],
  }
  for (const card of teacherCards) routes[`GET /activities/${card.id}`] = activityView(card)
  if (options.signedIn) routes['GET /auth/me'] = me
  return routes
}

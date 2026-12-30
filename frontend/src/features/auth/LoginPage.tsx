import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../../contract/classroomClient'
import { useAuth } from './AuthContext'
import { useIsPhone } from '../../shared/useIsPhone'
import { useFeatures } from '../../shared/publicConfig'
import { joinTarget, nextParam, safeNext } from '../../shared/next'
import { JoinLayout } from './JoinLayout'
import { errorCode, errorMessage } from '../../i18n/errors'
import { useT } from '../../i18n/useT'
import { Button, ButtonLink, PasswordInput } from '../../ui'
import { AuthLayout, Screws } from './AuthLayout'
import { JoinLoginBanner, usePublicPreview } from './JoinLoginCard'
import { type AccountRole, type Field, keepPasswordChars, LOGIN_PASSWORD_MAX, passwordProblem, problemsFrom422, type RegisterField, registerProblems, REGISTER_LIMITS, roleProblem, type Problem } from './registerChecks'

type Mode = 'login' | 'register' | 'forgot' | 'reset'
type Note = { key: string } | { error: unknown } | null
// 欄位錯誤存「描述」而不是句子：切換語言時會用新語言重新顯示
type FieldIssue = Problem | { field: RegisterField; code: string }

const TAKEN: Record<string, Field> = { USERNAME_TAKEN: 'username', EMAIL_TAKEN: 'email' }
const LINKS: Record<Mode, Mode[]> = {
  login: ['register', 'forgot'],
  register: ['login', 'forgot'],
  forgot: ['login', 'register'],
  reset: ['login'],
}

function modeOf(params: URLSearchParams): Mode {
  const raw = params.get('mode')
  if (raw === 'reset') return params.get('token') ? 'reset' : 'login'
  return raw === 'register' || raw === 'forgot' ? raw : 'login'
}

type Hooks = { onShown?(): void; onSubmitLogin?(): void; onSignedIn?(account: { account_role?: string; verified?: boolean; locale?: string | null }): void }

/** `onShown`／`onSubmitLogin`／`onSignedIn`：路由層用來先下載登入後的頁面。 */
export function LoginPage({ onShown, onSubmitLogin, onSignedIn }: Hooks = {}) {
  useEffect(() => { onShown?.() }, [])
  const { t } = useT('auth')
  const { account, refresh, signIn } = useAuth()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const mode = modeOf(params)
  const next = safeNext(params.get('next'))
  const [name, setName] = useState(''), [email, setEmail] = useState(params.get('email') ?? ''), [password, setPassword] = useState('')
  const [blocked, setBlocked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  const [issues, setIssues] = useState<Partial<Record<RegisterField, FieldIssue>>>({})
  // 身分跟使用者名稱、Email 一樣，切到登入、忘記密碼再切回來仍保留（同一個元件，不重設）
  const [role, setRole] = useState<AccountRole | null>(null)
  const refs: Record<RegisterField, RefObject<HTMLInputElement | null>> = {
    username: useRef<HTMLInputElement>(null), email: useRef<HTMLInputElement>(null), password: useRef<HTMLInputElement>(null),
    account_role: useRef<HTMLInputElement>(null),
  }
  const phone = useIsPhone()
  // 從課程邀請或活動 QR 來的註冊一律是學生、不給選；看 next 本身，不看現在是不是 J0 版面
  const studentOnly = joinTarget(next) !== null
  // 從課程邀請或活動 QR 來的登入：換成 J0 版面（只有登入模式；註冊、忘記密碼照 E1）
  const join = mode === 'login' ? joinTarget(next) : null
  const { courseName, guestAllowed, restricted } = usePublicPreview(join)
  // Guests switched off: the name page found out at submit (closed), or the preview says so up front (restricted).
  const closed = params.get('closed') === '1'
  // 後端的 demo_login；沒有或讀不到都當作沒有
  const { demoLogin: demo } = useFeatures()

  // 登入或註冊成功後 account 出現：已驗證回原網址，未驗證先到驗證頁（驗證完再回原網址）
  // 訪客也算有 account，但他可能是忘了舊帳號的密碼：忘記密碼的表單照樣給他看
  const guest = account?.kind === 'guest'
  if (account && mode !== 'reset' && !(guest && mode === 'forgot')) {
    const target = account.verified || account.kind === 'guest' ? next : '/verify?next=' + encodeURIComponent(next)
    return <Navigate to={target} replace />
  }

  function switchMode(target: Mode, keepNote: Note = null) {
    // 訪客的登入與註冊是另外兩頁（會保留訪客紀錄），在這一頁切過去會被導回首頁
    if (guest && (target === 'login' || target === 'register')) {
      const query = new URLSearchParams()
      if (target === 'login' && email.trim()) query.set('email', email.trim())
      if (next !== '/') query.set('next', next)
      const search = query.toString()
      navigate((target === 'login' ? '/guest/login' : '/guest/register') + (search && '?' + search), {
        replace: true, state: { passwordReset: mode === 'reset' && keepNote !== null },
      })
      return
    }
    const nextParams = new URLSearchParams()
    if (target !== 'login') nextParams.set('mode', target)
    if (params.get('next')) nextParams.set('next', params.get('next'))
    setParams(nextParams, { replace: true })
    setIssues({})
    setBlocked([])
    setNote(keepNote)
  }

  function showIssues(list: FieldIssue[]) {
    setIssues(Object.fromEntries(list.map(issue => [issue.field, issue])))
    setNote(null)
    refs[list[0].field].current?.focus()
  }

  function clearIssue(field: RegisterField) {
    setIssues(current => {
      if (!current[field]) return current
      const copy = { ...current }
      delete copy[field]
      return copy
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      if (mode === 'login') {
        // 趁登入請求在路上先執行首頁的程式，登入完直接畫出來
        onSubmitLogin?.()
        const signedIn = await api('/auth/login', 'POST', { login: name, password })
        signIn(signedIn)
        // 要在 signIn 之後：換帳號會清掉記憶體快取，先抓的話剛送出的讀取全部作廢
        onSignedIn?.(signedIn)
      } else if (mode === 'register') {
        const missingRole = studentOnly ? null : roleProblem(role)
        const problems = [...registerProblems({ username: name, email: email.trim(), password }), ...(missingRole ? [missingRole] : [])]
        if (problems.length) return showIssues(problems)
        setIssues({})
        signIn(await api('/auth/register', 'POST', {
          username: name, email: email.trim(), password, account_role: studentOnly ? 'student' : role,
          // 學生驗證完直接到原本要去的活動或課程，在別的瀏覽器打開信也一樣
          ...((studentOnly || role === 'student') && next !== '/' && { next }),
        }))
      } else if (mode === 'forgot') {
        await api('/auth/forgot-password', 'POST', { email })
        // 不論 Email 是否存在都說同一句；後端回的 message 不顯示
        setNote({ key: 'forgot.sent' })
      } else {
        const problem = passwordProblem(password)
        if (problem) return showIssues([problem])
        await api('/auth/reset-password', 'POST', { token: params.get('token'), password })
        await refresh() // 後端重設密碼會撤銷所有 session；同步清掉目前頁面的舊帳號狀態。
        setPassword('')
        switchMode('login', { key: 'reset.done' })
      }
    } catch (error) {
      const code = errorCode(error)
      if (mode === 'register' && (error as { status?: number })?.status === 422) {
        const problems = problemsFrom422((error as { detail?: unknown }).detail)
        if (problems.length) return showIssues(problems)
      }
      if (mode === 'register' && code && TAKEN[code]) return showIssues([{ field: TAKEN[code], code }])
      setNote({ error })
    } finally {
      setBusy(false)
    }
  }

  const issueText = (issue: FieldIssue) => 'code' in issue
    ? t(`common:errors.${issue.code}`)
    : t(`fieldErrors.${issue.field}.${issue.kind}`, { min: issue.min, max: issue.max })

  function input(field: Field, label: string, props: Record<string, unknown>, hint?: { id?: string; body: ReactNode; after?: ReactNode }) {
    const issue = issues[field]
    const errorId = `register-${field}-error`
    const control = {
      ref: refs[field],
      maxLength: REGISTER_LIMITS[field][1],
      'aria-invalid': issue ? true : undefined,
      'aria-describedby': [hint?.id, issue && errorId].filter(Boolean).join(' ') || undefined,
      ...props,
    }
    return <div className="auth-field">
      <label>
        {label}
        {/* 換模式就重新掛載，登入時打開的明碼不會帶到註冊或重設 */}
        {field === 'password' ? <PasswordInput key={mode} {...control} /> : <input {...control} />}
      </label>
      {hint?.body}
      {issue && <small id={errorId} role="alert" className="auth-field__error">{issueText(issue)}</small>}
      {hint?.after}
    </div>
  }

  // 註冊與重設的新密碼照後端規則：欄位下說明規則，不允許的字元打不進去並說明擋下了哪些
  // 送出不符時，完整規則的錯誤取代精簡說明，同一段規則不出現兩次（跟身分欄一樣）；驗證信說明接在密碼說明後（畫布 RoleRegister*）
  const newPassword = mode === 'register' || mode === 'reset'
  const passwordHint = newPassword ? {
    id: issues.password ? undefined : 'password-rule',
    body: <>
      {!issues.password && <small id="password-rule" className="auth-field__hint">{t('passwordRule')}</small>}
      {blocked.length > 0 && <small role="status" className="auth-field__hint">{t('blocked', { chars: blocked.map(c => (c === ' ' ? t('space') : c)).join(' ') })}</small>}
    </>,
    after: mode === 'register' && <small className="auth-field__hint">{t('register.hint')}</small>,
  } : undefined

  function fillDemo(username: string) {
    if (!demo) return
    setName(username)
    setPassword(demo.password)
    setIssues({})
    setNote(null)
  }

  // 測試帳號：只有後端說這個環境有（preview／QA／dev／本機）才出現，而且只填入、不送出
  const demoButtons = (rowClass: string, buttonClass: string) => mode === 'login' && demo && demo.accounts.length > 0
    ? <div role="group" aria-label={t('demo.title')}>
      <p className="auth-card__hint">{t('demo.title')}</p>
      <div className={rowClass}>
        {demo.accounts.map(item => <button key={item.username} type="button" className={buttonClass} onClick={() => fillDemo(item.username)}>
          {t(`demo.${item.role}`)} {item.username}
        </button>)}
      </div>
    </div>
    : null

  const noteText = note === null ? '' : 'key' in note ? t(note.key) : errorMessage(t, note.error)
  const hint = mode === 'forgot' ? t('forgot.hint') : ''

  const roleIssue = issues.account_role
  const roleChoice = mode !== 'register' ? null : studentOnly
    ? <p className="auth-role__fixed">{t('role.studentOnly')}</p>
    : <fieldset className="auth-role" aria-invalid={roleIssue ? true : undefined} aria-describedby={roleIssue ? 'register-account_role-error' : 'register-account_role-note'}>
      <legend>{t('role.legend')}<span className="auth-role__required" aria-hidden="true"> *</span></legend>
      <div className="auth-role__options">
        {(['student', 'teacher'] as const).map((value, index) => <label key={value} className={'auth-role__option' + (role === value ? ' auth-role__option--checked' : '')}>
          <input
            ref={index === 0 ? refs.account_role : undefined}
            type="radio"
            name="account_role"
            value={value}
            checked={role === value}
            onChange={() => { setRole(value); clearIssue('account_role') }}
          />
          <span className="auth-role__dot" aria-hidden="true" />
          <PersonIcon role={value} />
          <span className="auth-role__text">
            <b>{t(`role.${value}`)}</b>
            {value === 'teacher' && phone && <span className="auth-role__desktop">{t('role.desktopOnly')}</span>}
          </span>
        </label>)}
      </div>
      {roleIssue
        ? <small id="register-account_role-error" role="alert" className="auth-field__error">{issueText(roleIssue)}</small>
        : <small id="register-account_role-note" className="auth-field__hint">{t(phone && role === 'teacher' ? 'role.teacherPhoneNote' : 'role.note')}</small>}
    </fieldset>

  const fields = <>
    {(mode === 'login' || mode === 'register') && input('username', mode === 'login' ? t('fields.identifier') : t('fields.username'), {
      value: name, autoComplete: 'username', required: true,
      maxLength: mode === 'login' ? REGISTER_LIMITS.email[1] : REGISTER_LIMITS.username[1],
      onChange: event => { setName(event.target.value); clearIssue('username') },
    })}
    {(mode === 'register' || mode === 'forgot') && input('email', t('fields.email'), {
      type: 'email', value: email, autoComplete: 'email', required: true,
      onChange: event => { setEmail(event.target.value); clearIssue('email') },
    })}
    {mode !== 'forgot' && input('password', mode === 'reset' ? t('fields.newPassword') : t('fields.password'), {
      value: password, required: true,
      minLength: mode === 'login' ? 1 : REGISTER_LIMITS.password[0],
      maxLength: mode === 'login' ? LOGIN_PASSWORD_MAX : REGISTER_LIMITS.password[1],
      autoComplete: mode === 'login' ? 'current-password' : 'new-password',
      onChange: event => {
        if (newPassword) {
          const next = keepPasswordChars(event.target.value)
          setPassword(next.kept)
          setBlocked(next.blocked)
        } else {
          setPassword(event.target.value)
        }
        clearIssue('password')
      },
    }, passwordHint)}
    {roleChoice}
  </>

  if (join) return <JoinLayout>
    <div className="join-login">
      <JoinLoginBanner courseName={courseName} kind={join.kind} />
      <form className="join-login__card" onSubmit={event => void submit(event)}>
        {(() => {
          const limited = closed || restricted
          const course = join.kind === 'course'
          return <>
            <h1>{t(`join:login.${limited ? (course ? 'titleCourseLogin' : 'titleActivityLogin') : (course ? 'titleCourse' : 'titleActivity')}`)}</h1>
            {closed && <p className="join-login__lead">{t(course ? 'join:login.closedIntroCourse' : 'join:login.closedIntroActivity')}</p>}
            {limited && <p className="join-alert join-alert--warn" role="status">
              {t(`join:login.${closed ? 'closed' : 'restricted'}${course ? 'Course' : 'Activity'}`)}
            </p>}
          </>
        })()}
        {fields}
        {/* 方案 C：欄位在上；先是「登入並加入」，分隔線「不想註冊？」之後才是實心的「免註冊加入」 */}
        <div className="join-login__actions">
          <Button type="submit" variant="outline" className="join-login__submit" disabled={busy} aria-busy={busy}>
            {join.kind === 'course' ? t('join:login.submitCourse') : t('join:login.submitActivity')}
          </Button>
          {guestAllowed && !closed && <>
            <p className="join-login__divider" role="separator">{t('guest:join.divider')}</p>
            <ButtonLink variant="primary" className="join-login__guest" to={'/join/guest?next=' + encodeURIComponent(next)}>{t('guest:join.button')}</ButtonLink>
            <p className="join-login__guest-note">{t('guest:join.keep')}</p>
          </>}
        </div>
        <div className="join-login__links">
          <button type="button" className="join-link" onClick={() => switchMode('register')}>{t('join:login.register')}</button>
          <button type="button" className="join-link join-link--quiet" onClick={() => switchMode('forgot')}>{t('join:login.forgot')}</button>
        </div>
        {demoButtons('join-login__links', 'join-link')}
        <p role="status" className="auth-card__note">{noteText}</p>
      </form>
      <p className="join-login__note">{join.kind === 'course' ? t('join:login.registerNote') : t('join:login.registerNoteActivity')}</p>
    </div>
  </JoinLayout>

  return <AuthLayout className="auth-scene--login">
    <main className="auth-main">
      <section className="auth-board" aria-label={t('common:brand')}>
        <p className="auth-board__tagline">{t('hero.tagline')}</p>
      </section>
      <form className="auth-card" noValidate={mode === 'register'} onSubmit={event => void submit(event)}>
        <Screws />
        <h1>{t(`${mode}.title`)}</h1>
        {fields}
        {hint && <p className="auth-card__hint">{hint}</p>}
        <button type="submit" className="auth-button auth-button--primary" disabled={busy} aria-busy={busy}>
          {t(`${mode}.submit`)}<span aria-hidden="true">→</span>
        </button>
        {/* 沒有課程或活動：先成為訪客，進首頁再輸入課程代碼或掃碼；帶著 next 是為了從那一頁回來時還在 */}
        {mode === 'login' && <Link className="auth-button auth-button--quiet" to={{ pathname: '/join/guest', search: nextParam(next) }}>{t('guest:login.title')}</Link>}
        <div className="auth-card__links">
          {LINKS[mode].map(target => <button key={target} type="button" className="auth-button auth-button--quiet" onClick={() => switchMode(target)}>{t(`links.${target}`)}</button>)}
        </div>
        {demoButtons('auth-card__links', 'auth-button auth-button--quiet')}
        <p role="status" className="auth-card__note">{noteText}</p>
      </form>
    </main>
  </AuthLayout>
}

/** 身分選項的人形圖示：學生主色、老師資訊色（畫布 RoleRegister*） */
function PersonIcon({ role }: { role: AccountRole }) {
  return <svg className={`auth-role__icon auth-role__icon--${role}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="7.5" r="3.5" /><path d="M4.5 21a7.5 7.5 0 0 1 15 0" />
  </svg>
}

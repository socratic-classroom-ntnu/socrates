import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Avatar } from '../../../components/Avatar'
import { DesktopOnlyIllustration } from '../../../components/DesktopOnlyIllustration'
import type { components } from '../../../contract/classroomTypes'
import { useAuth } from '../../auth/AuthContext'
import { GuestHomeNotices } from '../../auth/GuestPanels'
import { accountName } from '../../../shared/accountName'
import { RereadNotice } from '../../../shared/RereadNotice'
import { nextChange, useReloadAt } from '../../../shared/useReloadAt'
import { useIsPhone, useNeedsComputer } from '../../../shared/useIsPhone'
import { EmptyClassroomIllustration } from '../../../components/EmptyClassroomIllustration'
import { greetingKey } from '../../../i18n/format'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, FormError } from '../../../ui'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { CreateCourseDrawer } from '../teach/CreateCourseDrawer'
import type { CourseDeleted } from '../teach/DeleteCourseDialog'
import { questionSource } from '../teach/editor/useQuestionPrefill'
import { LearningCard, TeachingCard } from './CourseCards'
import { JoinCodeForm } from './JoinCodeForm'
import '../../../styles/home.css'
import { avatarSrc } from '../../../contract/accountClient'

type Lists = components['schemas']['CourseLists']

/**
 * 帳號只有一個角色（P20、P21）：學生是 M2／M2m（「我的課程」標題列＋加入課程），老師是 H1t／H2t（教的課＋建立課程），
 * 手機老師是 S4m-t（請用電腦）。沒有分頁，網址上的 ?tab= 一律忽略；?create=1 只對老師開抽屜。
 */
export function HomePage() {
  const { account } = useAuth()
  const phone = useIsPhone()
  const teacher = account?.account_role === 'teacher'
  const needsComputer = useNeedsComputer()
  if (teacher && needsComputer) return <TeacherPhoneHome />
  return teacher ? <TeacherHome /> : <StudentHome phone={phone} />
}

function Greeting() {
  const { t } = useT('home')
  const { account } = useAuth()
  return <h1 className="home__greeting">{t(`greeting.${greetingKey(new Date())}`, { name: accountName(account) })}</h1>
}

function StudentHome({ phone }: { phone: boolean }) {
  const { t } = useT('home')
  const { account } = useAuth()
  const lists = useLocalizedResource<Lists>('/courses', { keep: true })
  const dialogueGone = useTold()?.dialogueGone
  const data = lists.data
  // 卡片上的活動到了開始或結束的時間，換成新的狀態
  useReloadAt(data && nextChange(data.learning.flatMap(course => course.highlight ?? [])), lists.reload)
  return <main className={'home' + (phone ? ' home--phone' : '')}>
    {/* 畫布 M2m：手機的掃描＋代碼列排在問候語下面；電腦版的加入課程在面板標題列右邊（Fizzy 11/16） */}
    <div className="home__head">
      <Greeting />
      {phone && <JoinCodeForm variant="phone" />}
    </div>
    {dialogueGone && <p className="home__notice" role="status">{t('dialogueGone')}</p>}
    <GuestHomeNotices account={account} />
    <section className="home__panel" aria-labelledby="home-learning-title">
      <div className="home__bar">
        <h2 id="home-learning-title" className="home__title">
          {t('learn.title')}
        </h2>
        {!phone && <JoinCodeForm variant="inline" />}
      </div>
      {lists.loading && !data && <div aria-busy="true" className="home__loading" />}
      {!data && !lists.loading && <FormError role="alert">{t('loadFailed')}</FormError>}
      {/* 卡片上只有連結，先給看；重讀失敗才說這是上次讀到的 */}
      {Boolean(lists.stale && lists.error) && <RereadNotice error={lists.error} retry={lists.reload} />}
      {data && (data.learning.length === 0
        ? <div className="home__empty">
          <EmptyClassroomIllustration />
          <h3>{t('empty.learnTitle')}</h3>
          <p>{t(phone ? 'empty.learnBodyPhone' : 'empty.learnBody')}</p>
          {/* 畫布 MyCoursesEmpty：也可以先到我的對話練習 */}
          <p>{t('empty.learnPractice')}</p>
          <ButtonLink variant="outline" className="home__practice" to="/my-dialogues">{t('empty.toPractice')}<span aria-hidden="true">→</span></ButtonLink>
        </div>
        : <div className="home__cards">
          {data.learning.map(course => <LearningCard key={course.id} course={course} phone={phone} />)}
        </div>)}
    </section>
  </main>
}

type Told = Partial<CourseDeleted> & { dialogueGone?: boolean }

/** What the page before left to say here (a deleted course, a dialogue that is gone), said once: a
 * reload or 上一頁 does not say it again. */
function useTold(): Told | null {
  const { state, pathname, search } = useLocation()
  const navigate = useNavigate()
  const left = state as Told | null
  const deletedCourse = typeof left?.deletedCourse === 'string' ? left.deletedCourse : undefined
  const dialogueGone = left?.dialogueGone === true
  const [told, setTold] = useState<Told | null>(null)
  useEffect(() => {
    if (deletedCourse === undefined && !dialogueGone) return
    setTold({ deletedCourse, dialogueGone })
    navigate(pathname + search, { replace: true, state: null })
  }, [deletedCourse, dialogueGone, navigate, pathname, search])
  return told
}

function TeacherHome() {
  const { t } = useT('home')
  const deletedCourse = useTold()?.deletedCourse
  const lists = useLocalizedResource<Lists>('/courses', { keep: true })
  const [params, setParams] = useSearchParams()
  const creating = params.get('create') === '1'
  const data = lists.data

  function openCreate() {
    const next = new URLSearchParams(params)
    next.set('create', '1')
    setParams(next, { replace: true })
  }
  function closeCreate() {
    const next = new URLSearchParams(params)
    // 從題庫來的題目一起清掉，不然之後再按「＋ 建立課程」會帶到舊題目
    for (const key of ['create', 'topic', 'bankItem']) next.delete(key)
    setParams(next, { replace: true })
  }

  const empty = data !== null && data.teaching.length === 0
  return <main className="home">
    <Greeting />
    {deletedCourse !== undefined && <p className="home__notice" role="status">{t('courseDeleted', { name: deletedCourse })}</p>}
    <section className="home__panel" aria-labelledby="home-teaching-title">
      <div className="home__bar">
        <h2 id="home-teaching-title" className="home__title">
          {t('teach.title')}
        </h2>
        {!empty && <Button variant="primary" onClick={openCreate}><span aria-hidden="true">+</span>{t('create')}</Button>}
      </div>
      {lists.loading && !data && <div aria-busy="true" className="home__loading" />}
      {!data && !lists.loading && <FormError role="alert">{t('loadFailed')}</FormError>}
      {data && (empty
        ? <div className="home__empty home__empty--teach">
          <EmptyClassroomIllustration />
          <h3>{t('empty.teachTitle')}</h3>
          <Button variant="primary" className="home__create-first" onClick={openCreate}><span aria-hidden="true">+</span>{t('empty.teachCreate')}</Button>
          <ol className="home__steps" aria-label={t('empty.stepsLabel')}>
            {(['create', 'invite', 'activity'] as const).map((step, index) => <li key={step}>
              <span className="home__step-number" aria-hidden="true">{index + 1}</span>
              <span><b>{t(`empty.steps.${step}.title`)}</b>{t(`empty.steps.${step}.body`)}</span>
            </li>)}
          </ol>
        </div>
        : <div className="home__cards">
          {data.teaching.map(course => <TeachingCard key={course.id} course={course} phone={false} />)}
        </div>)}
    </section>
    {creating && <CreateCourseDrawer onClose={closeCreate} question={questionSource(params)} />}
  </main>
}

/** S4m-t：老師帳號在手機上只有這一頁；頂部列與頭像選單照舊（可以登出）。手機帶 ?create=1 照舊轉 S4m。 */
function TeacherPhoneHome() {
  const { t } = useT('home')
  const { account } = useAuth()
  const [params] = useSearchParams()
  if (params.get('create') === '1') return <Navigate to="/teach/create-course" replace />
  const name = accountName(account)
  return <main className="home home--phone home--teacher-phone">
    <DesktopOnlyIllustration />
    <h1>{t('teacherPhone.title')}</h1>
    <p>{t('teacherPhone.body')}</p>
    <p className="home__signed-in">
      <Avatar name={name} src={avatarSrc(account)} />
      <span>{t('teacherPhone.signedIn', { name })}</span>
      <span className="home__role-tag">{t('teacherPhone.role')}</span>
    </p>
  </main>
}

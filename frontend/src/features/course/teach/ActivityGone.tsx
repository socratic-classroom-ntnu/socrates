import { ApiError } from '../../../contract/classroomClient'
import { useT } from '../../../i18n/useT'
import { ButtonLink } from '../../../ui'
import '../../../styles/teach.css'

/** The backend answers 404 alike for a deleted activity, a deleted course and someone else's. */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

/** A teacher's old link to an activity that is not there: trying again would not help. */
export function ActivityGone() {
  const { t } = useT('teach')
  return <main className="teach-page teach-page--message">
    <h1>{t('activityGone')}</h1>
    <ButtonLink variant="outline" to="/">{t('course.notFound.back')}</ButtonLink>
  </main>
}

import { useEffect, useRef } from 'react'
import { api } from '../../../contract/classroomClient'
import { backfillCourse, dropCourseReads, isPending, type Translations, translationsPath } from './translationApi'

const POLL_MS = 3000

/**
 * Once per opened course (null: none yet), in the background: fills the languages its name and
 * description never had, and calls `onWritten` when there may be new names to read. What another
 * tab, or this page before a refresh, is still writing is waited for. Nothing here shows an error.
 */
export function useCourseBackfill(courseId: string | null, onWritten: () => void) {
  const written = useRef(onWritten)
  written.current = onWritten

  useEffect(() => {
    if (courseId === null) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const wait = () => {
      timer = setTimeout(() => {
        void Promise.resolve(api(translationsPath('courses', courseId))).then(view => {
          if (!live) return
          if (isPending(view as Translations)) wait()
          else {
            dropCourseReads(courseId)
            written.current()
          }
        }).catch(() => undefined)
      }, POLL_MS)
    }

    void backfillCourse(courseId).then(result => {
      if (!live) return
      if (result.written) written.current()
      if (result.pending) wait()
    }).catch(() => undefined)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [courseId])
}

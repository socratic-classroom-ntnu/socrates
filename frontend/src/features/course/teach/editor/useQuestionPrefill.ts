import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { clipQuestion } from '../../bank/sameQuestion'

type Topic = components['schemas']['PracticeTopic']
type BankItem = components['schemas']['TeacherBankItemView']

/** 新增活動頁網址帶的題目：`?topic=` 是題庫商店的題目，`?bankItem=` 是個人題庫的題目；兩個都有時用 topic。 */
export type QuestionSource = { kind: 'topic' | 'bankItem'; id: string }
export type Question = { title: string; scenario: string }
export type PrefillStatus = 'none' | 'loading' | 'filled' | 'notFound' | 'failed'

export function questionSource(params: URLSearchParams): QuestionSource | null {
  const topic = params.get('topic')
  if (topic) return { kind: 'topic', id: topic }
  const item = params.get('bankItem')
  if (item) return { kind: 'bankItem', id: item }
  return null
}

class NotFound extends Error {}

async function fetchQuestion(source: QuestionSource): Promise<Question> {
  if (source.kind === 'topic') {
    const topics: Topic[] = await api('/solo/practice/bank')
    const topic = topics.find(entry => entry.id === source.id)
    if (!topic) throw new NotFound()
    return { title: topic.title, scenario: topic.body }
  }
  try {
    const item: BankItem = await api(`/teacher-bank/items/${encodeURIComponent(source.id)}`)
    return { title: item.title, scenario: item.scenario }
  } catch (error) {
    // 打錯、已刪除、別人的題目都是 404
    if (error instanceof ApiError && error.status === 404) throw new NotFound()
    throw error
  }
}

/**
 * Reads the question the URL names once and hands it to `onFilled` (only the two fields, cut to
 * the activity limits). The page takes the parameters out of the URL as soon as it has read them,
 * so a reload or a return from 先試一次 never reads the question again over what the teacher wrote;
 * a failed read can still be retried here.
 */
export function useQuestionPrefill(source: QuestionSource | null, onFilled: (question: Question) => void) {
  const [status, setStatus] = useState<PrefillStatus>(source ? 'loading' : 'none')
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const callbacks = useRef({ onFilled })
  callbacks.current = { onFilled }

  useEffect(() => {
    if (!source) return
    let live = true
    setStatus('loading')
    setError(null)
    fetchQuestion(source).then(
      question => {
        if (!live) return
        callbacks.current.onFilled(clipQuestion(question))
        setStatus('filled')
      },
      failure => {
        if (!live) return
        if (failure instanceof NotFound) {
          setStatus('notFound')
        } else {
          setStatus('failed')
          setError(failure)
        }
      },
    )
    return () => { live = false }
  }, [source, attempt])

  const retry = useCallback(() => setAttempt(current => current + 1), [])
  /** The teacher wrote, restored or picked the question themselves: the notice and its retry go,
   * so nothing read later can land over what they have. (Nothing can be edited while it loads.) */
  const abandon = useCallback(() => setStatus(current => current === 'notFound' || current === 'failed' ? 'none' : current), [])
  return { status, error, retry, abandon }
}

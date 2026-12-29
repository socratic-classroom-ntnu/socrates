import { useMemo, useState } from 'react'
import { useT } from '../../../../i18n/useT'
import { Button, Chip, ChipGroup, Select } from '../../../../ui'
import { WAITING, waitingKind, type Waiting } from './studentStatus'
import type { DecisionFactors, Progress, ProgressStudent, Stance } from './types'
import styles from './analysis.module.css'

type Status = 'placed' | Waiting
const STATUSES: Status[] = ['placed', ...WAITING]

/** 沒有指定學生（或網址上的學生不在名單裡）時，打開第一位已經開始的學生。 */
export const currentStudent = (progress: Progress, selected: string | null): ProgressStudent | null =>
  progress.students.find(student => student.enrollment_id === selected)
  ?? progress.students.find(student => student.overall !== 'not_started') ?? progress.students[0] ?? null

/** 選學生：搜尋姓名、依立場與狀態篩選，旁邊是上一位／下一位（照篩選後的順序）。 */
export function StudentPicker({ progress, factors, stances, nameOf, selected, onSelect }: {
  progress: Progress; factors: DecisionFactors; stances: Stance[]; nameOf(enrollmentId: string): string; selected: string | null; onSelect(id: string): void
}) {
  const { t } = useT('teach')
  const [stance, setStance] = useState<string>('all')
  const [status, setStatus] = useState<Status | 'all'>('all')
  const first = useMemo(() => new Map(factors.students.flatMap(student => {
    const scenario = student.scenarios.find(item => item.scenario_index === 0)
    return scenario ? [[student.enrollment_id, scenario] as const] : []
  })), [factors])
  // 沒有設定立場的活動，確認過第一個情境就是「已確認」，沒有「尚未歸立場」這回事
  const statusOf = (student: ProgressStudent): Status => {
    const confirmed = first.get(student.enrollment_id)
    return confirmed && (confirmed.stance_id !== null || stances.length === 0) ? 'placed' : waitingKind(student, confirmed !== undefined)
  }
  const everyone = progress.students
  const shown = everyone.filter(student => (stance === 'all' || first.get(student.enrollment_id)?.stance_id === stance) && (status === 'all' || statusOf(student) === status))
  const current = currentStudent(progress, selected)
  const order = shown.some(student => student.enrollment_id === current?.enrollment_id) ? shown : everyone
  const at = order.findIndex(student => student.enrollment_id === current?.enrollment_id)
  if (!current) return null

  return <div className={styles.picker}>
    <Select id="analysis-student" className={styles.pickerSelect} value={current.enrollment_id} listLabel={t('analysis.student.pick')} placeholder={nameOf(current.enrollment_id)} align="end"
      search={{ label: t('analysis.student.search'), placeholder: t('analysis.student.search') }}
      note={<div className={styles.pickerFilters}>
        {stances.length > 0 && <>
          <span>{t('analysis.student.stanceFilter')}</span>
          <ChipGroup label={t('analysis.student.stanceFilter')}>
            <Chip pressed={stance === 'all'} onClick={() => setStance('all')}>{t('analysis.student.all')}</Chip>
            {stances.map(item => <Chip key={item.id} pressed={stance === item.id} onClick={() => setStance(item.id)}>{item.label}</Chip>)}
          </ChipGroup>
        </>}
        <span>{t('analysis.student.statusFilter')}</span>
        <ChipGroup label={t('analysis.student.statusFilter')}>
          <Chip pressed={status === 'all'} onClick={() => setStatus('all')}>{t('analysis.student.all')}</Chip>
          {STATUSES.filter(key => stances.length > 0 || key !== 'undecided').map(key => <Chip key={key} pressed={status === key} onClick={() => setStatus(key)}>{t(`analysis.student.status.${key}`)}</Chip>)}
        </ChipGroup>
      </div>}
      options={shown.map(student => ({
        value: student.enrollment_id,
        label: nameOf(student.enrollment_id),
        description: first.get(student.enrollment_id)?.stance_label ?? t(`analysis.student.status.${statusOf(student)}`),
        badge: student.attention ? <span className={styles.flag}>{t('live.marks.column')}</span> : undefined,
      }))}
      onChange={onSelect} />
    <Button variant="outline" disabled={at <= 0} onClick={() => onSelect(order[at - 1].enrollment_id)}>{t('analysis.student.prev')}</Button>
    <Button variant="outline" disabled={at >= order.length - 1} onClick={() => onSelect(order[at + 1].enrollment_id)}>{t('analysis.student.next')}</Button>
  </div>
}

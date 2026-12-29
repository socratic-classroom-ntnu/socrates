import { useId, type ReactNode } from 'react'
import type { ModelOption, SystemAIView } from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { Select, type SelectOption } from '../Select/Select'
import styles from './ModelSelect.module.css'
import { recommendedIn } from './recommendedModels'

export type Effort = NonNullable<SystemAIView['effort']>
export const defaultEffort: Effort = 'medium'
const LEVELS: Effort[] = ['low', 'medium', 'high']

/** 選單底部的思考強度；adjustable 為 false 時停用並說明這個模型不能調。 */
export type EffortChoice = { value: Effort; adjustable: boolean; onChange: (effort: Effort) => void }

/**
 * 這個模型能不能調思考強度：先看服務的清單，清單外的看已存的連線。都不知道時不說「不能調」，
 * 儲存後以後端的回傳為準；自訂相容服務一律不能調。
 */
export function effortAdjustable(adapter: string, model: string, models: ModelOption[], saved: { adapter: string | null; model: string | null; effort_adjustable: boolean } | null): boolean {
  if (adapter === 'openai-compatible') return false
  const listed = models.find(item => item.id === model)
  if (listed) return listed.effort_adjustable
  return saved && saved.adapter === adapter && saved.model === model ? saved.effort_adjustable : true
}

/** 「思考強度：中」；不能調或沒有值時是 null。 */
export function useEffortText() {
  const { t } = useT('common')
  return (effort: Effort | null, adjustable: boolean) => (effort && adjustable ? t('modelSelect.effortValue', { level: t(`modelSelect.levels.${effort}`) }) : null)
}

/**
 * AI 模型選單：搜尋框、推薦模型、全部模型，最下面固定的「思考強度」。後台系統 AI 與老師的 AI 設定共用。
 * 有 `effort` 時選了模型不關，可以接著調強度；語音模型不傳 `effort`，就是一般的模型清單。
 */
export function ModelSelect({ id, value, models, provider, freeBadge, allLabel, effort, onChange, ...select }: {
  id: string
  value: string
  models: ModelOption[]
  /** Shown as the provider line for services whose list has none. */
  provider: string
  freeBadge: ReactNode
  /** Heading of the whole list, e.g. 「全部模型 · 12 個」. */
  allLabel: string
  effort?: EffortChoice
  onChange: (modelId: string) => void
  listLabel: string
  placeholder: string
  disabled: boolean
  invalid: boolean
  describedBy?: string
  search: { label: string; placeholder: string }
  typedLabel: (text: string) => string
  note: (state: { query: string; matches: number }) => ReactNode
  align?: 'start' | 'end'
  className?: string
}) {
  const { t } = useT('common')
  const effortText = useEffortText()
  const option = (model: ModelOption): SelectOption => ({
    value: model.id, label: model.name, description: model.provider ?? provider, badge: model.free ? freeBadge : undefined,
  })
  const recommended = effort ? recommendedIn(models) : []
  return <Select
    {...select}
    id={id}
    value={value}
    options={models.map(option)}
    featured={recommended.length ? {
      label: t('modelSelect.recommended'),
      options: recommended.map(({ model, note }) => ({ ...option(model), description: t(`modelSelect.notes.${note}`) })),
      restLabel: allLabel,
    } : undefined}
    valueDetail={effort && value ? effortText(effort.value, effort.adjustable) ?? undefined : undefined}
    stayOpen={Boolean(effort)}
    footer={effort && <EffortControl {...effort} />}
    onChange={onChange}
  />
}

function EffortControl({ value, adjustable, onChange }: EffortChoice) {
  const { t } = useT('common')
  const id = useId()
  return <div className={styles.effort} role="radiogroup" aria-labelledby={`${id}-title`} aria-describedby={`${id}-note`} aria-disabled={!adjustable || undefined}>
    <span id={`${id}-title`} className={styles.title}>{t('modelSelect.effort')}</span>
    <div className={styles.levels}>
      {LEVELS.map(level => <label key={level} className={styles.level}>
        <input
          type="radio"
          name={id}
          value={level}
          checked={adjustable && level === value}
          disabled={!adjustable}
          onChange={() => onChange(level)}
          // Enter in a radio would submit the form around the menu.
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
        />
        <span>{t(`modelSelect.levels.${level}`)}</span>
      </label>)}
    </div>
    <span id={`${id}-note`} className={styles.note} aria-live="polite">{t(adjustable ? `modelSelect.levelNotes.${value}` : 'modelSelect.notAdjustable')}</span>
  </div>
}

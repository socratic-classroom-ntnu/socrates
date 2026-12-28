import { useT } from '../../../../i18n/useT'
import type { Mark } from '../analysis/types'

/** 導師標記的種類（危險傾向／惡意離題），即時頁、逐字稿與分析頁共用。 */
export function MarkTags({ marks }: { marks: Mark[] }) {
  const { t } = useT('teach')
  return <span className="tc-marks">{marks.map(mark => <span key={mark} className={`tc-mark tc-mark--${mark}`}>{t(`live.marks.${mark}`)}</span>)}</span>
}

import { classNames } from '../../../../ui/classNames'
import styles from './analysis.module.css'

/** 立場的顏色，照老師設定的順序固定；null 是還沒歸立場。立場最多六個（後端 ActivityExpansion 的上限）。 */
const TONES = [styles.tone0, styles.tone1, styles.tone2, styles.tone3, styles.tone4, styles.tone5]
export const toneClass = (tone: number | null) => tone === null ? styles.toneNone : TONES[tone % TONES.length]

/** 立場的形狀：顏色之外的第二種編碼，色覺辨識有困難或黑白列印時也分得出來。 */
export function StanceMark({ tone, size = 10 }: { tone: number | null; size?: number }) {
  return <svg className={classNames(styles.mark, toneClass(tone))} width={size + 4} height={size + 4} viewBox="-7 -7 14 14" aria-hidden="true">{shape(tone)}</svg>
}

function shape(tone: number | null) {
  switch (tone) {
    case 1: return <rect x={-4.5} y={-4.5} width={9} height={9} rx={1.5} />
    case 2: return <rect x={-4.2} y={-4.2} width={8.4} height={8.4} rx={1.5} transform="rotate(45)" />
    case 3: return <path d="M0 -5.5L5 3.8L-5 3.8Z" />
    case 4: return <path d="M0 5.5L5 -3.8L-5 -3.8Z" />
    case 5: return <path d="M-2 -5.5H2V-2H5.5V2H2V5.5H-2V2H-5.5V-2H-2Z" />
    default: return <circle r={5} />
  }
}

// 題庫的兩個新圖示（Figma 元件庫 圖示/書籤 1718-902、圖示/試答 1691-1474）。路徑照 Figma，顏色跟著文字。
// 第 2、3 份從這裡 import。

type IconProps = { size?: number }

/** 書籤：「存到個人題庫」 */
export function BookmarkIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M6 4H18V20L12 16L6 20V4Z" />
  </svg>
}

/** 試答：「先試一次」（第 3 份） */
export function TrialIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M21 12C20.9925 13.362 20.6373 14.6996 19.9682 15.8859C19.2991 17.0723 18.3382 18.0681 17.1765 18.7792C16.0148 19.4902 14.6908 19.8929 13.3299 19.949C11.969 20.0052 10.6163 19.7129 9.4 19.1L4 20L5 15.4C4.54913 13.2783 4.95958 11.0643 6.14106 9.24523C7.32254 7.42612 9.17827 6.15087 11.3 5.7C13.4217 5.24913 15.6357 5.65959 17.4548 6.84106C19.2739 8.02254 20.5491 9.87827 21 12Z" />
    <path d="M9.5 10C9.72649 9.46821 10.1302 9.03134 10.6426 8.76371C11.1549 8.49609 11.7441 8.41426 12.31 8.53215C12.8758 8.65004 13.3834 8.96036 13.7462 9.4103C14.109 9.86025 14.3047 10.422 14.3 11C14.3 12.6 12 13 12 14.2M12 17H12.01" />
  </svg>
}

/** 書架：個人題庫（跟側欄「個人題庫」同一個圖案），個人題庫空白狀態用 */
export function ShelfIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 4v16M9 4v16M14 4l5 16" />
  </svg>
}

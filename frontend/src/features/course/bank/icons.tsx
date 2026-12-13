// 題庫的圖示（Figma 元件庫 圖示/書籤 1718-902、圖示/試答 1691-1474，和題庫 2/3 畫框裡的圖示）。路徑照 Figma，顏色跟著文字。
// 第 2、3 份從這裡 import。

type IconProps = { size?: number }

/** 書籤：「存到個人題庫」 */
export function BookmarkIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M6 4H18V20L12 16L6 20V4Z" />
  </svg>
}

/** 試答：「先試一次」（第 3 份） */
// Figma 5-1 黑板下那行的鎖頭（1718-1896），路徑照原檔
export function LockIcon({ size = 14 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.16667" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4.08333 6.41667H9.91667C10.561 6.41667 11.0833 6.939 11.0833 7.58333V11.0833C11.0833 11.7277 10.561 12.25 9.91667 12.25H4.08333C3.439 12.25 2.91667 11.7277 2.91667 11.0833V7.58333C2.91667 6.939 3.439 6.41667 4.08333 6.41667Z" />
    <path d="M4.66667 6.41667V4.08333C4.66667 3.4645 4.9125 2.871 5.35008 2.43342C5.78767 1.99583 6.38116 1.75 7 1.75C7.61884 1.75 8.21233 1.99583 8.64992 2.43342C9.0875 2.871 9.33333 3.4645 9.33333 4.08333V6.41667" />
  </svg>
}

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

// 以下照 Figma 題庫 2/3 畫框（4-1 下拉、4-2 右側欄）裡的圖示路徑，顏色跟著文字

/** 書本：「從題庫挑選」、右側欄「題庫推薦」分頁 */
export function BookIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.33333" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M2.66667 3.33333C2.66667 2.97971 2.80714 2.64057 3.05719 2.39052C3.30724 2.14048 3.64638 2 4 2H12.6667V12.6667H4C3.64638 12.6667 3.30724 12.8071 3.05719 13.0572C2.80714 13.3072 2.66667 13.6464 2.66667 14V3.33333Z" />
    <path d="M2.66667 14V3.33333M6 5.33333H10" />
  </svg>
}

/** 勾：「已帶入」 */
export function CheckIcon({ size = 14 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M2.91667 7L5.83333 9.91667L11.0833 4.08333" />
  </svg>
}

/** 向下箭頭：「＋新增活動 ▾」 */
export function ChevronDownIcon({ size = 18 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4.5 6.75L9 11.25L13.5 6.75" />
  </svg>
}

/** 向右箭頭：「查看所有題目 >」 */
export function ChevronRightIcon({ size = 18 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M6.75 4.5L11.25 9L6.75 13.5" />
  </svg>
}

// 以下是 AI 出題分頁的圖示，顏色跟著文字

const strokeProps = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false } as const

/** 文件：拖放框左邊那張、Word／文字檔的列 */
export function DocumentIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6M9 9h2" />
  </svg>
}

/** PDF：拖放框中間那張、PDF 的列 */
export function PdfIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
    <path d="M8.5 17.5c1.5-1 3.5-4 4-7 .2-1.2-1.2-1.4-1.3-.2-.3 2.7 2.3 5.3 4.6 5.6 1 .1 1-1.1 0-1.2-2.4-.2-6.2 1.4-7.3 2.8z" />
  </svg>
}

/** 圖片：拖放框右邊那張、圖片的列 */
export function ImageIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="9.5" r="1.6" /><path d="M21 16l-5-5-9 9" />
  </svg>
}

/** 簡報：PPT 的列 */
export function SlidesIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <rect x="3" y="4" width="18" height="13" rx="2" /><path d="M12 17v4M8 21h8" />
  </svg>
}

/** T 字：「貼上文字」 */
export function TextIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <path d="M5 5h14M12 5v15M9 20h6" />
  </svg>
}

/** 地球：「加入連結」 */
export function GlobeIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps}>
    <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
  </svg>
}

/** 上傳箭頭：「上傳」 */
export function UploadIcon({ size = 14 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} strokeWidth={2.2}>
    <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
  </svg>
}

/** 星芒：「生成題目」 */
export function SparkleIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M12 2l1.8 5.2L19 9l-5.2 1.8L12 16l-1.8-5.2L5 9l5.2-1.8zM19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z" />
  </svg>
}

/** 繞圈箭頭：「重新生成」 */
export function RegenerateIcon({ size = 16 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} strokeWidth={2}>
    <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />
  </svg>
}

/** ✕：移除一列 */
export function CloseIcon({ size = 14 }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" {...strokeProps} strokeWidth={2}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
}

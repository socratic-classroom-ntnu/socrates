// Line icons for 老師的資料 (24px grid, currentColor), as in the design.
const base = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

export function FileIcon() {
  return <svg {...base}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></svg>
}

export function PlayIcon() {
  return <svg {...base}><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" /></svg>
}

export function GlobeIcon() {
  return <svg {...base}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>
}

export function ChevronRight() {
  return <svg {...base}><path d="M9 6l6 6-6 6" /></svg>
}

export function ChevronLeft() {
  return <svg {...base}><path d="M15 6l-6 6 6 6" /></svg>
}

export function ExternalIcon() {
  return <svg {...base} width={16} height={16}><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
}

export function MinusIcon() {
  return <svg {...base}><path d="M5 12h14" /></svg>
}

export function PlusIcon() {
  return <svg {...base}><path d="M12 5v14M5 12h14" /></svg>
}

export function FitWidthIcon() {
  return <svg {...base}><path d="M4 5v14M20 5v14" /><path d="M8 12h8M10 9l-3 3 3 3M14 9l3 3-3 3" /></svg>
}

export function TrashIcon() {
  return <svg {...base}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
}

export function LinkIcon() {
  return <svg {...base}><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg>
}

export function UploadIcon() {
  return <svg {...base}><path d="M12 16V4M7 9l5-5 5 5" /><path d="M5 20h14" /></svg>
}

export function LockIcon() {
  return <svg {...base} width={14} height={14}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
}

export function InfoIcon() {
  return <svg {...base} width={16} height={16}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
}

export function SearchIcon() {
  return <svg {...base}><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></svg>
}

export function PencilIcon() {
  return <svg {...base} width={14} height={14}><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
}

export function ChevronDown() {
  return <svg {...base} width={14} height={14}><path d="M6 9l6 6 6-6" /></svg>
}

export function BookIcon() {
  return <svg {...base} width={16} height={16}><path d="M4 19V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M9 7h6" /></svg>
}

export function materialIcon(display: string) {
  if (display === 'pdf') return <FileIcon />
  if (display === 'youtube') return <PlayIcon />
  return <GlobeIcon />
}

/**
 * The voice mode's icons, drawn in the text colour so they work on the dark card and on both
 * full-screen grounds. Minimize is Figma's (749:1099, Simple Design System) path as exported;
 * Maximize, Sun and Moon are the same 2px rounded line family.
 */

type Props = { size?: number }

function Icon({ size = 22, children }: Props & { children: React.ReactNode }) {
  return <svg width={size} height={size} viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
}

export function MinimizeIcon({ size }: Props) {
  return <Icon size={size}><path d="M7.33333 2.75V5.5C7.33333 5.98623 7.14018 6.45255 6.79636 6.79636C6.45255 7.14018 5.98623 7.33333 5.5 7.33333H2.75M19.25 7.33333H16.5C16.0138 7.33333 15.5475 7.14018 15.2036 6.79636C14.8598 6.45255 14.6667 5.98623 14.6667 5.5V2.75M14.6667 19.25V16.5C14.6667 16.0138 14.8598 15.5475 15.2036 15.2036C15.5475 14.8598 16.0138 14.6667 16.5 14.6667H19.25M2.75 14.6667H5.5C5.98623 14.6667 6.45255 14.8598 6.79636 15.2036C7.14018 15.5475 7.33333 16.0138 7.33333 16.5V19.25" /></Icon>
}

/** Minimize turned inside out: the corners point outwards. */
export function MaximizeIcon({ size }: Props) {
  return <Icon size={size}><path d="M7.33333 2.75H4.58333C3.57081 2.75 2.75 3.57081 2.75 4.58333V7.33333M19.25 7.33333V4.58333C19.25 3.57081 18.4292 2.75 17.4167 2.75H14.6667M14.6667 19.25H17.4167C18.4292 19.25 19.25 18.4292 19.25 17.4167V14.6667M2.75 14.6667V17.4167C2.75 18.4292 3.57081 19.25 4.58333 19.25H7.33333" /></Icon>
}

export function SunIcon({ size = 14 }: Props) {
  return <Icon size={size}>
    <circle cx="11" cy="11" r="3.7" />
    <path d="M11 1.8V3.6M11 18.4V20.2M4.5 4.5L5.8 5.8M16.2 16.2L17.5 17.5M1.8 11H3.6M18.4 11H20.2M4.5 17.5L5.8 16.2M16.2 5.8L17.5 4.5" />
  </Icon>
}

export function MoonIcon({ size = 14 }: Props) {
  return <Icon size={size}><path d="M19.25 11.72A8.25 8.25 0 1 1 10.28 2.75a6.42 6.42 0 0 0 8.97 8.97Z" /></Icon>
}

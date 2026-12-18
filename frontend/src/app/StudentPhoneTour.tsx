import { Tour, type TourStep } from './Tour'

const steps: TourStep[] = [
  { key: 'student.1', path: /^\/$/ },
  { key: 'student.2', selector: '[data-tour="phone-join-course"]', path: /^\/$/ },
  { key: 'student.3', selector: '[data-tour="home-courses"]', path: /^\/$/ },
  { key: 'student.4', selector: '[data-tour="practice-nav"]', path: /^\/$/, nextPath: '/my-dialogues' },
  { key: 'student.5', selector: '[data-tour="practice-first-available"], [data-tour="practice-page"]', path: /^\/my-dialogues$/ },
  { key: 'student.6', selector: '[data-tour="practice-first-available"], [data-tour="practice-page"]', path: /^\/my-dialogues$/ },
  { key: 'student.7', selector: '[data-tour="notifications-nav"]', path: /^\/my-dialogues$/, nextPath: '/notifications' },
  { key: 'student.8', selector: '[data-tour="notification-list"]', path: /^\/notifications$/ },
  { key: 'student.9', selector: '[data-tour="profile-menu"]', path: /^\/notifications$/ },
  { key: 'student.10', path: /^\/notifications$/ },
]

export function StudentPhoneTour() { return <Tour audience="student" variant="phone" steps={steps} /> }

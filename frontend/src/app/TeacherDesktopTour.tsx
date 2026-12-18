import { Tour, type TourStep } from './Tour'

const steps: TourStep[] = [
  { key: 'teacher.1', path: /^\/$/ },
  { key: 'teacher.2', selector: '[data-tour="teacher-create"]', path: /^\/$/ },
  { key: 'teacher.3', selector: '[data-tour="teacher-courses"]', path: /^\/$/, nextTargetSelector: 'a[href^="/teach/courses/"]', fallbackIndex: 4 },
  { key: 'teacher.4', selector: '[data-tour="teacher-course-main"]', path: /^\/teach\/courses\/[^/]+$/ },
  { key: 'teacher.5', selector: '[data-tour="teacher-bank-nav"]', path: /^(?:\/|\/teach\/courses\/[^/]+)$/, nextPath: '/teach/bank/mine' },
  { key: 'teacher.6', selector: '[data-tour="teacher-bank-main"]', path: /^\/teach\/bank\/mine$/ },
  { key: 'teacher.7', selector: '[data-tour="teacher-store-nav"]', path: /^\/teach\/bank\/mine$/, nextPath: '/teach/bank/store' },
  { key: 'teacher.8', selector: '[data-tour="teacher-store-main"]', path: /^\/teach\/bank\/store$/ },
  { key: 'teacher.9', selector: '[data-tour="teacher-settings-nav"]', path: /^\/teach\/bank\/store$/, nextPath: '/teach/ai-settings' },
  { key: 'teacher.10', selector: '[data-tour="teacher-ai-settings-main"]', path: /^\/teach\/ai-settings$/ },
  { key: 'teacher.11', selector: '[data-tour="notifications-nav"]', path: /^\/teach\/ai-settings$/, nextPath: '/notifications' },
  { key: 'teacher.12', selector: '[data-tour="notification-list"]', path: /^\/notifications$/ },
  { key: 'teacher.13', selector: '[data-tour="profile-menu"]', path: /^\/notifications$/ },
  { key: 'teacher.14', path: /^\/notifications$/ },
]

export function TeacherDesktopTour() { return <Tour audience="teacher" variant="desktop" steps={steps} /> }

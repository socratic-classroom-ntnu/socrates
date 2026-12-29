export const NAMESPACES = ['common', 'auth', 'shell', 'teach', 'home', 'join', 'learn', 'editor', 'solo', 'practice', 'guest', 'feedback', 'admin', 'notifications', 'bank', 'teacherBank', 'materials'] as const;
export type Namespace = typeof NAMESPACES[number];

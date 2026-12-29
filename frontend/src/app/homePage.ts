import { lazyPage } from './lazyPage'

// 登入後的第一頁：登入頁按送出時就先 import，和登入請求同時進行
export const HomePage = lazyPage(() => import('../features/course/home/HomePage').then(m => m.HomePage))

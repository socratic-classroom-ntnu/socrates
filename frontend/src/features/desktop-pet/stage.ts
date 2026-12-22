/** 好感度到這個數字，角色表才會多出「舞台」。 */
export const STAGE_AFFECTION = 5

/**
 * 舞台背後大螢幕要播的影片。把影片放進 `assets/`，在這裡 import 後改成它，
 * 例如 `import stageClip from './assets/stage.mp4'` 再 `export const STAGE_VIDEO: string | null = stageClip`。
 * 還是 null 的時候不顯示螢幕，只有 Mr.Ji 在台上跳舞。
 */
export const STAGE_VIDEO: string | null = null

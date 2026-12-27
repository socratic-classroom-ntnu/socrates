# Course Management（課程與活動）（後端）

課程 → 活動 → 題目：開課、選課（課程代碼）、活動編輯與開放時間。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：後端；default owner：後端開發團隊
- 可依賴的模組：platform、identity-access、ai-providers、llm-runtime

檔案範圍：
- `backend/app/modules/course_management/`

契約：
- 課程與活動（/courses/*、/course-join/*、/activities/*）（產生型別 ✅）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->

## 刪除課程

- `DELETE /courses/{id}`：只有這門課的老師能刪，成功回 204；其他人和課程不存在時一樣是 404 `COURSE_NOT_FOUND`。老師看到的 `available_actions` 有 `delete`。
- 軟刪除：只把 `courses.deleted` 設成 true。活動、選課、對話都留在資料庫，活動自己的 `deleted` 不跟著改；課程有沒有刪，只看 `Course.deleted`。
- 刪除後老師、學生、訪客都看不到這門課：課程頁、首頁列表、活動、對話、歷史紀錄、通知；課程代碼、加入連結、活動連結一律當作不存在。
- 上傳的教材在同一個交易裡刪掉，包括草稿和還沒附到活動上的（`materials.purge_course`）。
- 老師的課都刪掉之後就能刪帳號（`account_records.blocking_courses` 不算已刪的課）。
- 私人課程（`practice_account_id` 不是 null）不在 `/courses` 裡，不能用這個端點刪，行為不變。

讀課程要走共用入口，不要自己 `db.get(Course, …)`：

| 要讀什麼 | 用哪個 |
|---|---|
| 一門課 | `course_rows.live`（其他模組用 `service.live_course`），已刪的回 None |
| 帳號在這門課的身分 | `courses.access_for` |
| 一個活動 | `activities.get_activity` |

同時發生時靠課程那一列的鎖（`course_rows.live` 的 `lock`）：在課裡新增東西用 `use`，改課程資料用 `change`，刪除用 `delete`。`use` 彼此不互擋；`delete` 會等進行中的寫入結束，之後才來的寫入會等刪除完成，然後得到 404。上鎖順序：課程 → 選課或作答 → 活動。

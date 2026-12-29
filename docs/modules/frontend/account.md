# 個人設定（前端）

帳號選單「設定」進來的頁面：顯示名稱、頭像（裁切後上傳）、變更密碼、語言、刪除帳號；電腦版用對話框，手機版用內頁。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：前端；default owner：前端開發團隊；視覺：視覺設計團隊
- 可依賴的模組：platform、contract、auth、desktop-pet

檔案範圍：
- `frontend/src/features/account/`

契約：
- 個人設定（/account）（產生型別 ✅）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->

## 刪除帳號

老師還有課程時不能刪帳號（409 `ACCOUNT_HAS_COURSES`）：畫面列出這些課程，並說明先到每門課的「課程設定」刪除課程。

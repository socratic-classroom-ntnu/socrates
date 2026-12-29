# Auth（前端）

登入、註冊、Email 驗證、重設密碼畫面。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：前端；default owner：前端開發團隊；視覺：視覺設計團隊
- 可依賴的模組：platform、contract
- Figma：Figma:Project/Socratic.Socratic · Frontend.06 Identity & Access.模組卡

檔案範圍：
- `frontend/src/features/auth/`
- `frontend/src/features/entrance/`

契約：
- 帳號（/auth/*）（產生型別 ✅；端點在 routes/classroom.py）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->

## 註冊後回到原本要去的地方

學生掃活動 QR 或點課程邀請後註冊，註冊與重寄驗證信都帶著 `next`；後端檢查是站內路徑才寫進驗證信的連結（`identity_access/contracts.py` 的 `site_path`，規則跟 `shared/next.ts` 的 `safeNext` 一樣，兩邊要一起改），不合格就當作沒有。點信裡的連結驗證後直接到那裡；在別的瀏覽器打開就先登入再過去。目的地只在連結裡，不存資料庫。老師註冊不帶。

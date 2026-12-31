# 北護智慧預選課與課程規劃系統 (NTUNHS Course Planner)

本專案針對國立臺北護理健康大學現行「課程查詢系統」之操作痛點進行前後端重構與安全強化，提供輕量化多條件檢索、14-bit 位元遮罩衝堂判斷、預排週課表、畢業門檻追蹤、中英雙語與深色模式。

* **正式部署網站**：[https://ntunhs-course-system2.onrender.com](https://ntunhs-course-system2.onrender.com)
* **GitHub 專案倉庫**：[https://github.com/mochi0821/ntunhs-course-system2](https://github.com/mochi0821/ntunhs-course-system2)
* **管理員後台路徑**：`https://ntunhs-course-system2.onrender.com/#/admin`

---

## 系統架構圖

本系統採用標準 **四層式 Web 應用架構（N-Tier Layered Architecture）**，結合前端單頁應用、資安中介層、模組化 RESTful API、SQLite 資料層與 DevSecOps 自動化掃描部署流程：

```mermaid
flowchart TB
  subgraph L1["1. Client Layer（使用者表現層）"]
    direction LR
    User["學生 / 管理者瀏覽器與手機 (RWD)"]
    SPA["React 19 + Material UI SPA<br/>Vite 建置 · 雙層 CSP · sessionStorage"]
    User --> SPA
  end

  subgraph L2["2. Edge & Security Middleware Layer（邊緣傳輸與資安中介層）"]
    direction LR
    Edge["Render HTTPS 反向代理<br/>TLS 加密 · HSTS"]
    SecMW["Express 安全中介層<br/>Helmet (CSP / X-Frame-Options: DENY)<br/>CORS 白名單 · Rate Limiting"]
    AuthMW["身份與權限驗證中介層<br/>JWT HS256 · 資料庫即時角色與 token_version 檢核"]
    Edge --> SecMW --> AuthMW
  end

  subgraph L3["3. Application / API Layer（後端業務邏輯層 · Node.js 24 + Express）"]
    direction LR
    StaticSrv["靜態資源服務<br/>client/dist"]
    AuthAPI["認證模組 /api/auth/*<br/>scrypt 加鹽 · 5 次失敗鎖定<br/>密碼強度 · 登出撤銷"]
    CourseAPI["課程模組 /api/courses/*<br/>分頁檢索 · 14-bit 位元遮罩<br/>管理者 CRUD · 500 筆交易匯入"]
    SchedAPI["課表模組 /api/schedule/*<br/>衝堂／先修／25 學分檢核<br/>128-bit 無個資分享連結"]
  end

  subgraph L4["4. Data Persistence Layer（資料持久層）"]
    DB[("SQLite 資料庫 (node:sqlite)<br/>Parameterized SQL 參數化查詢<br/>users · courses · programs · user_schedules · shared_schedules")]
  end

  subgraph CI["DevSecOps & CI/CD（自動化掃描與部署）"]
    direction LR
    Repo["GitHub Repository<br/>mochi0821/ntunhs-course-system2"]
    Actions["GitHub Actions<br/>CodeQL SAST · npm audit · 15 項資安測試"]
    Repo --> Actions
  end

  SPA -->|"HTTPS / Same-Origin JSON (300ms Debounce)"| Edge
  SecMW --> StaticSrv
  AuthMW --> AuthAPI
  AuthMW --> CourseAPI
  AuthMW --> SchedAPI
  AuthAPI --> DB
  CourseAPI --> DB
  SchedAPI --> DB
  Repo -.->|"Auto-Deploy"| Edge
```

---

## 資料庫關聯圖 (ERD)

```mermaid
erDiagram
  USERS ||--o{ USER_SCHEDULES : "plans"
  COURSES ||--o{ USER_SCHEDULES : "scheduled_in"
  COURSES ||--o{ COURSE_PROGRAMS : "belongs_to"
  PROGRAMS ||--o{ COURSE_PROGRAMS : "contains"
  USERS {
    int id PK
    string username UK
    string password_hash
    string role
    string name
    string department
    int grade
    string completed_courses
    int token_version
  }
  COURSES {
    int id PK
    string code UK
    string semester
    string department
    int grade
    string name_zh
    string name_en
    int credits
    string category
    int weekday
    string periods
    int period_mask
    int min_grade
  }
  PROGRAMS {
    int id PK
    string code UK
    string name
    string name_en
    int required_credits
  }
  SHARED_SCHEDULES {
    string token PK
    string semester
    string course_ids
    string created_at
  }
```

---

## 專案目錄結構（架構分層）

```text
.
├── client/                     # 前端 React 19 + Vite + Material UI
│   ├── index.html              # 含 Referrer-Policy 與建置期注入之生產 CSP
│   ├── vite.config.js          # Vite 建置與生產 CSP 外掛
│   └── src/
│       ├── api.js              # API 封裝、sessionStorage 權杖管理與 401 自動登出
│       ├── App.jsx             # 狀態管理、課程檢索、排課與畢業學分計算邏輯
│       ├── MaterialWorkspace.jsx # Material UI 雙語／深色模式 RWD 介面
│       └── i18n.js             # 中英文語系文案資源
├── server/                     # 後端 Express + SQLite API
│   ├── index.js                # 伺服器入口、Helmet 安全標頭、CORS、RateLimit 與全域錯誤處理
│   ├── db.js                   # SQLite Schema 初始化、scrypt 密碼雜湊與 14-bit 位元遮罩工具
│   ├── seed_1151.js            # 115-1 學期課程種子資料
│   ├── import_xls.js           # CSV / HTML 課表匯入工具
│   ├── middleware/
│   │   └── auth.js             # JWT HS256 簽發／驗證、資料庫即時角色與 token_version 檢查
│   └── routes/
│       ├── auth.js             # 登入（含失敗鎖定與計時等化）、註冊（密碼強度）、登出撤銷、已修課程
│       ├── courses.js          # 課程多條件分頁查詢（LIKE 跳脫）、管理者 CRUD 與交易式批次匯入
│       └── schedule.js         # 個人預排課表、衝堂與 25 學分檢核、128-bit 無個資分享連結
├── tests/                      # Node 內建自動化單元與資安回歸測試（15 項全數通過）
│   ├── server.test.mjs
│   └── worker.test.mjs
├── worker/                     # Cloudflare Worker 代理與安全標頭執行期
└── .github/workflows/sast.yml  # GitHub Actions 自動化 SAST (CodeQL) ＋ npm audit ＋ 測試
```

---

## 核心功能與 Use Case

1. **輕量化多條件檢索**：支援關鍵字、學期、系所、課別、年級、課程分類、跨系學程與指定節次篩選（300ms 防抖 AJAX 局部更新與伺服器端分頁）。
2. **14-bit 位元遮罩節次比對**：支援嚴格／彈性節次匹配，加入預排時即時檢查同學習衝堂、年級資格、先修科目與 25 學分上限。
3. **預排週課表與無個資分享**：點擊課表空堂格位可反向找課；分享功能產生 **128-bit 隨機識別碼**，僅包含課程清單、不含姓名與學號。
4. **畢業門檻進度追蹤**：依資管系 113 學年度四技畢業門檻（總學分 128、通識必修 28、專業必修 62、專業選修 19、一般選修 19、跨系／跨域 4、雙學程 20）提供自行備註與預排模擬估算。
5. **雙語介面、深色模式與管理者後台**：支援中／英文切換（含全系所翻譯與手機版入口）、高對比深色主題、以及管理者課程 CRUD 與 JSON 批次匯入（單次上限 500 筆）。

---

## API 規格摘要

| 方法 | 路徑 | 說明 | 權限 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | 服務健康檢查 | Public |
| `GET` | `/api/courses/meta` | 取得學期、系所、課別與學程清單 | Public |
| `GET` | `/api/courses` | 多條件分頁查詢課程（含資格預審與衝堂過濾） | Optional Auth |
| `POST` | `/api/courses` | 新增課程 | Admin |
| `PUT` | `/api/courses/:id` | 修改課程 | Admin |
| `DELETE` | `/api/courses/:id` | 刪除課程 | Admin |
| `POST` | `/api/courses/import` | JSON 批次匯入課程（上限 500 筆、SQLite 交易保護） | Admin |
| `POST` | `/api/auth/login` | 使用者登入（回傳 HS256 JWT，5 次失敗鎖定 15 分鐘） | Public |
| `POST` | `/api/auth/register` | 註冊學生帳號（8–128 碼英數混合密碼檢查） | Public |
| `POST` | `/api/auth/logout` | 登出並遞增 `token_version` 即時撤銷舊 JWT | Auth |
| `GET` | `/api/auth/me` | 取得目前登入使用者資訊 | Auth |
| `POST` | `/api/auth/completed-courses/toggle` | 標記／取消已修過課程備註 | Auth |
| `GET` | `/api/schedule` | 取得個人預排課表 | Auth |
| `POST` | `/api/schedule` | 加入課程至預排課表（衝堂／先修／年級／25 學分檢核） | Auth |
| `DELETE` | `/api/schedule/:courseId` | 自預排課表移除課程 | Auth |
| `POST` | `/api/schedule/share` | 產生 128-bit 無個資課表分享連結 | Auth |
| `GET` | `/api/schedule/shared/:token` | 透過分享識別碼檢視公開課表 | Public |

---

## 本地部署與啟動說明

### 1. 環境需求
* **Node.js 22.5+**（建議 **Node.js v24**，使用內建 `node:sqlite` 模組）

### 2. 安裝相依套件與建置前端
```bash
npm ci --include=dev
npm --prefix client ci --include=dev
cp .env.example .env
npm run build
```

### 3. 環境變數設定（`.env`）
請於根目錄建立 `.env` 並設定以下變數（**切勿將 `.env` 提交至 GitHub**）：
* `PORT=3001`
* `NODE_ENV=development`
* `JWT_SECRET=<請填入至少 32 碼之高強度隨機字串>`
* `DEMO_STUDENT_PASSWORD=<選填，測試學生帳號 student01 密碼>`
* `DEMO_ADMIN_PASSWORD=<選填，管理者帳號 admin01 密碼>`

### 4. 執行資安測試與啟動伺服器
```bash
npm test
npm start
```
啟動完成後，於瀏覽器開啟 `http://localhost:3001`。

---

## 雲端部署說明（Render 單站全包）

本專案採前後端同源部署，由 Express 伺服器同時提供已建置之 React 前端與 `/api/*` 服務：

* **Runtime**：`Node`
* **Root Directory**：*（留空）*
* **Build Command**：`npm ci --include=dev && npm --prefix client ci --include=dev && npm run build`
* **Start Command**：`npm start`
* **Environment Variables**：
  * `NODE_ENV` = `production`
  * `NODE_VERSION` = `24`
  * `JWT_SECRET` = *（使用 Render Generate 產生之隨機金鑰）*
  * `DEMO_ADMIN_PASSWORD` = *（自訂管理員密碼）*
  * `DEMO_STUDENT_PASSWORD` = *（自訂學生測試密碼）*

---

## 資安合規與弱點掃描摘要

本專案已完成 **原始碼靜態安全檢測（SAST）**、**套件漏洞掃描（`npm audit`）**、**線上弱點掃描（VA / 被動 DAST）** 與 **15 項自動化資安回歸測試**，達成 **0 Critical / 0 High / 0 Medium** 風險標準：

* **零硬編碼憑證**：全面使用 `process.env` 注入金鑰與測試密碼（未設定時執行期以 `crypto.randomBytes` 隨機產生）。
* **完整瀏覽器安全標頭**：`HSTS`、`Content-Security-Policy`（HTTP＋`<meta>` 雙層）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`、`/api/*` `Cache-Control: no-store`，並移除 `X-Powered-By`。
* **強化認證與授權**：`crypto.scryptSync` 加鹽雜湊＋`timingSafeEqual`＋計時等化、JWT 強制 `HS256`、每次請求回查資料庫驗證最新角色與 `token_version`、登出即時撤銷、單一帳號 5 次失敗鎖定 15 分鐘、速率限制（API 300/15m、Auth 30/15m）。
* **零已知相依套件漏洞**：前後端 `npm audit --audit-level=low` 皆為 **0 vulnerabilities**。
* **完整自動化測試**：`npm test` **15 / 15 全部通過**。
* **正式檢測證明文件（PDF）**：
  * [原始碼安全檢測報告 (SAST Report)](./docs/NTUNHS_SAST_Report_zh-TW.pdf)
  * [弱點掃描與安全評估報告 (VA Report)](./docs/NTUNHS_VA_Report_zh-TW.pdf)

---

## 團隊成員分工

| 姓名 | 學號 | GitHub 帳號 | 主要負責項目 |
| --- | --- | --- | --- |
| 黃玥慈 | 132214205 | `kileyou123-maker` | 第二版系統架構建立（GitHub Pages + Render + PostgreSQL，[course-system](https://github.com/kileyou123-maker/course-system)）、核心功能整合、Bug 修復與回歸測試、雲端部署維護 |
| 曾珈薰 | 132214230 | — | 期末專題口頭報告 |
| 謝吉茂 | 132214207 | — | 期末專題口頭報告（負責簡報 3 頁） |
| 孫語婕 | 132214246 | — | 期末專題書面報告撰寫、口頭報告 |
| 洪思玄 | 132214235 | `mochi0821` | 早期全端開發與課程資料整理（[ntunhs-course-system-web](https://github.com/mochi0821/ntunhs-course-system-web)）、資安弱點修正與掃描清零（CodeQL / npm audit，[course-system-main](https://github.com/mochi0821/ntunhs-course-system-main)）、簡報製作（21 頁）、文件撰寫與測試驗證 |

> 說明：部分前期開發與資安修正先於個人倉庫完成並驗證，再整合至本主倉庫，故 GitHub `Contributors` 統計圖表未完整反映全部歷史修改行數；上述連結可供查驗原始 Commit 紀錄與掃描結果。
> 非程式開發組員負責書面報告與口頭報告，其貢獻記錄於期末報告文件，未反映於 Git commit。

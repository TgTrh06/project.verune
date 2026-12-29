# Báo cáo Rà soát, Kiểm thử Toàn diện & Đánh giá Chất lượng — Verune (Trước vs Sau Cải tiến)

> **Ngày kiểm thử:** `29/12/2026`  
> **Baseline (Trước):** `main` `3bebf76` (`77.5 / 100` · **`CHƯA ĐẠT GATE`**)  
> **Bản vá (Sau):** `develop` `1888ba8` → `main` `f779415` (**`93.0 / 100` · Hạng A · `ĐẠT GATE`**, CI/CD `52440938361` & `52442079032` **`success`**)  
> **Môi trường:** Local Docker PostgreSQL 17 + Live Production Sandbox cô lập (`https://pyneath.vercel.app` & `https://api-production-f39495da.up.railway.app`)

---

## 1. Tóm tắt Điều hành (Before vs After)

| Hạng mục | Trước cải tiến (`3bebf76`) | Sau cải tiến (`f779415`) |
|---|---|---|
| **Tổng điểm B2B Production** | **`77.5 / 100`** *(Hạng B)* | **`93.0 / 100`** *(Hạng A · **`+15.5 điểm`**)* |
| **Hard Gate (`>= 1 P0`)** | **`CHƯA ĐẠT GATE`** (`1` P0, `6` P1) | **`ĐẠT GATE`** (**`0` P0, `0` P1 chặn**) |
| **iPhone / Safari (WebKit) Đăng nhập** | `403 Forbidden` (ITP chặn cookie cross-site) | **`200 OK` · First-party `HttpOnly` + SSE `200 OK`** |
| **12-Case Benchmark CI/CD** | `11/12` (`98.96%` FieldAcc · `98.21%` BBox) | **`12/12` (`100.00%` FieldAcc · `100.00%` BBox · `FraudF1=1.00`)** |
| **Fraud Shield `1C26-TVR` vs `1C26TVR`** | Lọt kiểm tra (`fraud: []`) | **Bắt chính xác `DUPLICATE_INVOICE`** |
| **Web Security Headers (`vercel.json`)** | `1/5` (chỉ có `HSTS`) | **`5/5` (`HSTS`, `CSP` LF SHA-256, `XCTO`, `XFO`, `RP`) · `0` lỗi CSP** |
| **WCAG 2.1 AA (`@axe-core/playwright`)** | `6` nhóm (`1` critical `label`, `5` serious) | **`0` critical** (`#demo`, `#vendor-submit`, single-check `#overview`: `0` lỗi; `1` node transient minor) |
| **Ops Scripts (`load-core` & `restore`)** | Lỗi `409` & false-fail `ordinal_position` | **Cả 2 `status: "passed"` (`30 VU`, `15` bảng PG17)** |

---

## 2. Bảng điểm Chi tiết 7 Trục (100 Điểm)

| # | Trục đánh giá | Trọng số | Trước | Sau | Thay đổi & Cơ sở chấm điểm |
|---|---|:---:|:---:|:---:|---|
| 1 | **Nghiệp vụ E2E 3 vai trò (14 UC)** | `20` | `19.0` | **`19.0`** | `14/14` UC pass; giữ `-1.0đ` cho `P3-01` (toast che ô tổng tiền `1440px`) & `P3-02` (cắt dòng phụ NCC) |
| 2 | **AI/OCR NĐ123 & Fraud Shield** | `20` | `13.0` | **`18.5`** | **`+5.5đ`**: CI `12/12 (100%)`, `DUPLICATE_INVOICE` PASS, `edge1/1b/8` `8/8`+`8/8` BBox, `edge2` hết `HTTP 500` (`-1.5đ` vì `edge2` quá mờ vẫn `0/8`) |
| 3 | **Bảo mật OWASP & Toàn vẹn SHA-256** | `20` | `17.0` | **`19.5`** | **`+2.5đ`**: `5/5` header Web + `0` lỗi CSP + API `XFO: DENY` + `403` trước `400` + IDOR/CSRF/SoD/SQL tamper PASS |
| 4 | **UI/UX, Responsive, Cross-Browser, WCAG AA & i18n** | `15` | `9.0` | **`14.0`** | **`+5.0đ`**: **WebKit iPhone `403 → 200 OK` + SSE**, `0px` overflow, `0` leak EN, `0` critical Axe |
| 5 | **Hiệu năng, Core Web Vitals & Chịu tải** | `10` | `8.0` | **`8.5`** | **`+0.5đ`**: `load-core.cjs` 30 VU PASS (`p95≤252ms`), 50 VU `160.5 RPS`, Prod 20-VU Proxy `0%` err (`p95=1,062ms` do hop Vercel→Railway) |
| 6 | **Chất lượng Mã nguồn, Kiến trúc & Coverage** | `10` | `7.5` | **`9.0`** | **`+1.5đ`**: Sửa `load-core` & `verify-restore`, làm mới Playwright E2E + WebKit, dọn mô tả Single-Enterprise (`-1.0đ` cho refactor 18 file ≥600 dòng hậu bảo vệ) |
| 7 | **Hạ tầng, CI/CD & Khả năng Vận hành** | `5` | `4.0` | **`4.5`** | **`+0.5đ`**: `verify-restore` 15 bảng PASS, CI xanh `12/12` benchmark, Vercel `0` runtime error 7 ngày |
| | **TỔNG ĐIỂM** | **`100`** | **`77.5`** | **`93.0`** | **`+15.5 điểm` · `CHƯA ĐẠT GATE` → `ĐẠT GATE` (`0` P0)** |

---

## 3. Sổ đăng ký Lỗi & Kết quả Khắc phục (`P0–P3`)

| ID | Mức | Vấn đề & Vị trí (`file:line`) | Trạng thái | Bằng chứng xác minh |
|---|:---:|---|---|---|
| **P0-01** | `P0` | iPhone/Safari WebKit `403` khi đăng nhập ([identity-http.adapter.ts](file:///d:/projects/apps/project.verune/apps/api/src/modules/identity/presentation/identity-http.adapter.ts#L45-L51)) | ✅ **ĐÃ VÁ** | Vercel rewrite `/api/v1/:path*` → Railway; WebKit `200 OK` + SSE `200 OK` (`after_webkit_iphone_overview.png`) |
| **P1-01** | `P1` | Vượt rào `DUPLICATE_INVOICE` với dấu `-`/`/` ([expense_matcher.py](file:///d:/projects/apps/project.verune/services/agent/app/reconciliation/expense_matcher.py#L24-L25)) | ✅ **ĐÃ VÁ** | `3854/1C26TVR` vs `00003854/1C26-TVR` → `fraud: ["DUPLICATE_INVOICE"]` |
| **P1-02** | `P1` | Ảnh mờ timeout `30.2s` trả `HTTP 500` ([expense-agent-client.ts](file:///d:/projects/apps/project.verune/apps/api/src/modules/expenses/infrastructure/expense-agent-client.ts#L229-L245)) | ✅ **ĐÃ VÁ** | Tesseract `timeout=7s` + map `504`/`422`; `edge2` trả `HTTP 200` (`17.3s`) |
| **P1-03** | `P1` | Xoay `180°` & dọc hẹp trích `0/8` ([document_extractor.py](file:///d:/projects/apps/project.verune/services/agent/app/reconciliation/document_extractor.py)) | ✅ **ĐÃ VÁ** | OSD + rotation fallback + upscale → `edge1/1b/8` đều **`8/8` trường & `8/8` BBox** |
| **P1-04** | `P1` | Thiếu 4 HTTP security headers ([vercel.json](file:///d:/projects/apps/project.verune/vercel.json)) | ✅ **ĐÃ VÁ** | Đủ `5/5` headers (HSTS, CSP SHA-256 LF, XCTO, XFO: DENY, RP), **`CSP_ERRORS = 0`** |
| **P1-05** | `P1` | `6` nhóm vi phạm WCAG 2.1 AA (`file-dropzone`, `AppSidebar`, `NotificationBell`, `AgentMonitorPanel`, `ExpensesListPage`, `ReviewQueuePage`) | ✅ **ĐÃ VÁ** | `0` critical, `0` `nested-interactive`, `0` `color-contrast`, `0` `link-name`, `0` `scrollable-region-focusable` |
| **P1-06** | `P1` | Hardcode `12` sandbox/`15p`/IP ([demo.service.ts](file:///d:/projects/apps/project.verune/apps/api/src/modules/expenses/application/demo.service.ts#L989-L991)) | ✅ **ĐÃ VÁ** | Env config `DEMO_SANDBOX_RATE_LIMIT_MAX=40`, `DEMO_EVALUATE_RATE_LIMIT_MAX=90` |
| **P2-01** | `P2` | `BM10` hụt `invoiceNumber` (`11/12`) | ✅ **ĐÃ VÁ** | CI `52440938361`: **`12/12` (`100%` FieldAcc, `100%` BBoxCov)** |
| **P2-03** | `P2` | `load-core.cjs` trùng MST `0100109106` → `409` | ✅ **ĐÃ VÁ** | `validTaxCodeForIndex` mod-11; `30 VU` **`status: "passed"` (`0` lỗi)** |
| **P2-04** | `P2` | `verify-database-restore.cjs` false-fail `ordinal_position` | ✅ **ĐÃ VÁ** | Bỏ `ordinal_position`; `15` bảng **`status: "passed"`** |
| **P2-05** | `P2` | Playwright E2E cũ (`6` route) | ✅ **ĐÃ VÁ** | `navigation.spec.ts` `11` route Admin + Vendor + Axe + `mobile-safari` trong `e2e.yml` |
| **P2-06** | `P2` | Nghi vấn `vat_csv` thiếu UTF-8 BOM | ✅ **KHÔNG LỖI** | Raw bytes **`[239, 187, 191]` (`EF BB BF`)** (`res.text()` tự cắt BOM theo spec) |
| **P2-07** | `P2` | `PATCH /organization` trả `400` trước `403`; API thiếu `XFO` | ✅ **ĐÃ VÁ** | Trả `403` trước Zod; Helmet `frameguard: { action: 'deny' }` |
| **P2-09** | `P2` | Mô tả `"Multi-Tenant"` cũ trong `package.json` | ✅ **ĐÃ VÁ** | Đổi sang `"Single-Enterprise"`; `0` cảnh báo `import fitz` |
| **P2-02/08, P3-01..04** | `P2/P3` | `#demo` LCP `3.58s`, `18` file ≥600 dòng, toast đè ô tổng tiền, cắt dòng phụ NCC, dọn Sandbox/Railway cũ | 🕒 **HẬU BẢO VỆ** | Ghi nhận cho lộ trình tối ưu dài hạn sau bảo vệ |

---

## 4. Stress-Test AI/OCR & Bảo mật / PG17

### 4.1 8 Ca Hóa đơn Biên Thực chiến trên Railway Agent (Trước vs Sau)

| Ca kiểm thử biên | Trước (`3bebf76`) | Sau (`f779415`) |
|---|---|---|
| `edge1_rotated90.png` (xoay 90°) | `200` · `7/8` · `0` BBox (`11.6s`) | **`200` · `8/8` · `8` BBox** (`15.2s`) |
| `edge1b_rotated180.png` (xoay 180°) | `200` · **`0/8`** · `0` BBox (`12.2s`) | **`200` · `8/8` · `8` BBox** (`17.2s`) |
| `edge2_blur_lowcontrast.png` (mờ/nhiễu) | **`500`** timeout (`30.2s`) | **`200`** không crash (`17.3s`, `0/8` cần nhập tay) |
| `edge3_multipage.pdf` (PDF 3 trang) | `200` · `8/8` · `8` BBox (`4.4s`) | **`200` · `8/8` · `8` BBox** (`4.8s`) |
| `edge4_multi_vat_discount.xml` | `200` · `8/8` · `fraud=[]` | **`200` · `8/8` · `fraud=[]`** |
| `edge5_dup_norm` (`1C26TVR` vs `1C26-TVR`) | **`fraud=[]` (lọt!)** | **`fraud=["DUPLICATE_INVOICE"]`** |
| `edge6_missing_sig_math_err.xml` | `200` · `2/2` fraud | **`200` · `2/2` fraud** |
| `edge7_fake_magic.pdf` & `edge7_xxe.xml` | `400` blocked | **`400` blocked** |
| `edge8_extreme_aspect.png` (`420×1600`) | `200` · **`0/8`** · `0` BBox (`21.6s`) | **`200` · `8/8` · `8` BBox** (`17.3s`) |

### 4.2 Local PG17, SQL Tamper & Production Concurrency
- **SQL SHA-256 Tamper (`verune_load`):** Trước sửa `valid=true (checked 3)` → `UPDATE audit_events SET payload=... WHERE seq=2` → **`valid=false, brokenAtSeq=2`**!
- **`load-core.cjs` (30 VU · 15s · PG17):** **`status: "passed"`** (`core-read` `552` req `p95=196ms`, `workspace-read` `182` `p95=211ms`, `core-write` `126` `p95=252ms`, `org-read` `40` `p95=176ms`, **`0%` lỗi**).
- **Local Burst 50 VU (15s · PG17):** Read `2,407` req (**`160.5 RPS`, `p95=281ms`**), Write `265` req (**`17.7 RPS`, `p95=388ms`**), **`0%` lỗi**.
- **`verify-database-restore.cjs` (`pg_dump → pg_restore` 15 bảng):** **`{"status":"passed","tables":15}`**.
- **Production 20 VU qua Vercel Proxy (`/api/v1/demo/samples`):** **`20/20` `HTTP 200`, `0%` lỗi**, `p50=994ms`, `p95=1,062ms` *(gọi thẳng Railway: `p95=182ms`)*.

---

## 5. Minh chứng Hình ảnh Trước & Sau (`./evidence/`)

### Đối chiếu `P0-01` trên iPhone 13 Safari (WebKit)
| Trước cải tiến (`403 Forbidden`) | Sau cải tiến (`200 OK` · First-Party + SSE) |
|:---:|:---:|
| ![Trước — iPhone Safari 403](./evidence/before_webkit_iphone_403.png) | ![Sau — iPhone Safari 200 OK](./evidence/after_webkit_iphone_overview.png) |

### Giao diện Production Desktop & Scan Viewer
- ![Scan Viewer PDF 3 trang](./evidence/before_scan_viewer_pdf.png)
- ![Tổng quan Desktop sau cải tiến](./evidence/after_overview_desktop.png)
- ![Tổng quan Mobile 390px](./evidence/before_overview_mobile.png)
- ![Firefox Desktop EN](./evidence/before_firefox_en.png)
- ![Demo Mobile 390px](./evidence/before_demo_mobile.png)

# Báo cáo Rà soát & Đánh giá Chất lượng Toàn diện — Verune (Baseline v1)

> **Ngày kiểm thử:** `29/12/2026` · **Phiên bản đánh giá:** `main` `3bebf76` / `develop` `2389f73`  
> **Môi trường:** Local (Docker PostgreSQL 17, Node 22 V8 Coverage, Python 3.12, Playwright 3 engines) + Production Sandbox cô lập (`pyneath.vercel.app` & `api-production-f39495da.up.railway.app`)  
> **Trạng thái:** **Phiên bản Baseline Trước cải tiến** (sẽ được cập nhật thành báo cáo Trước vs Sau sau khi hoàn tất gói cải tiến)

---

## 1. Kết luận Điều hành (Executive Summary)

| Chỉ số | Kết quả Baseline v1 |
|---|---|
| **Tổng điểm B2B Production** | **`77.5 / 100`** *(Hạng B — Nền tảng kỹ thuật vững, cần vá lỗi biên & iOS trước bảo vệ/go-live)* |
| **Hard Gate (Luật chặn `>= 1 P0`)** | **`CHƯA ĐẠT GATE`** — **`1` lỗi `P0`**, **`6` lỗi `P1`**, **`9` lỗi `P2`**, **`4` đề xuất `P3`** |
| **Rủi ro chính trước Bảo vệ ĐATN** | **iPhone/Safari (WebKit) không đăng nhập được (`403`)** do ITP chặn cookie cross-site |

### Top 5 Điểm mạnh Nổi bật
1. **Cô lập bảo mật & toàn vẹn kiểm toán rất chắc:** Cross-Org IDOR (`404`), Cross-Vendor IDOR (`403`, `0` rò rỉ), CSRF (`403`), RBAC (`403`), SoD (`403`), khử CSV Formula Injection (`'`), chống dò email OTP (`200` giống hệt), `0` secret trong `46` JS chunk, và **kiểm thử giả mạo SQL trực tiếp trên PG17 bắt đúng `brokenAtSeq: 2`**.
2. **Đủ 14/14 Use Case sống end-to-end:** Chuỗi `v1 → v2`, SSE real-time (`4` event), Scan Viewer PDF `3` trang tô khung xanh/đỏ chính xác, xuất XLSX/CSV và Agent Monitor telemetry thật.
3. **Responsive & Song ngữ VI–EN xuất sắc:** `0px` tràn ngang trên toàn bộ `16` màn Admin × `3` viewport + `7` màn Vendor × `2` viewport + Firefox + WebKit; `0` lỗi console/network; `0` chuỗi UI Việt sót ở chế độ `EN`.
4. **Chịu tải tốt cả Local lẫn Production:** Local 50-VU PG17 đạt `160.5 RPS` đọc (`p95=281ms`) và `17.7 RPS` ghi (`p95=388ms`) với `0%` lỗi; Live 20-VU Production đạt `0%` lỗi (`p95=182–313ms`).
5. **Kỷ luật kỹ thuật & CI/CD tốt:** `0` `TODO`/`FIXME`, `0` `console.log`, `0` import cycle (`131` web + `69` API files), `0` lỗ hổng High/Critical, `5/5` CI/CD gần nhất xanh (`3m06s–3m45s`).

---

## 2. Bảng điểm Chi tiết 7 Trục (100 Điểm)

| # | Trục đánh giá | Trọng số | Điểm Baseline | Tỷ lệ | Chỉ số thực đo nổi bật |
|---|---|:---:|:---:|:---:|---|
| 1 | Nghiệp vụ E2E 3 vai trò (14 UC) | `20` | **`19.0`** | 95% | `14/14` UC pass; SSE `4/4` event; Scan Viewer PDF `3` trang |
| 2 | AI/OCR NĐ123 & Fraud Shield | `20` | **`13.0`** | 65% | CI 12-ca: `98.96%` FieldAcc (`11/12`), `98.21%` BBox, `FraudF1=1.00`; lỗi `P1-01/02/03` |
| 3 | Bảo mật OWASP & Toàn vẹn SHA-256 | `20` | **`17.0`** | 85% | IDOR/CSRF/RBAC/SoD/CSV/SQL tamper PASS; thiếu 4 header `vercel.json` (`P1-04`) |
| 4 | UI/UX, Responsive, Cross-Browser, WCAG AA & i18n | `15` | **`9.0`** | 60% | `0px` overflow, `0` leak EN; **WebKit iPhone `403` (`P0-01`)**, 6 nhóm lỗi Axe (`P1-05`) |
| 5 | Hiệu năng, Core Web Vitals & Chịu tải | `10` | **`8.0`** | 80% | Local 50-VU `160.5 RPS`/`0%` err; Prod 20-VU `p95≤313ms`; `#demo LCP=3.58s`, OCR ảnh `11.6–21.6s` |
| 6 | Chất lượng Mã nguồn, Kiến trúc & Coverage | `10` | **`7.5`** | 75% | Web `84/84`, API `51/51` (`80.95%` lines / `73.60%` branches), Python `31` pass (`1` skip) |
| 7 | Hạ tầng, CI/CD & Khả năng Vận hành | `5` | **`4.0`** | 80% | `5/5` CI xanh, Vercel `0` runtime err 7d; `verify-restore` false-fail, `vat_csv` thiếu BOM |
| | **TỔNG ĐIỂM** | **`100`** | **`77.5`** | **77.5%** | **Gate: `CHƯA ĐẠT GATE`** |

---

## 3. Sổ đăng ký Lỗi & Hạn chế Baseline (`P0–P3`)

- **`P0-01`** (`apps/api/src/modules/identity/presentation/identity-http.adapter.ts:45-51`): iPhone/Safari (WebKit) không đăng nhập được (`403`) do ITP chặn cookie cross-site giữa `vercel.app` và `railway.app`.
- **`P1-01`** (`services/agent/app/reconciliation/expense_matcher.py:24-25`): Vượt rào `DUPLICATE_INVOICE` khi ký hiệu có dấu gạch ngang (`1C26-TVR` vs `1C26TVR`).
- **`P1-02`** (`services/agent` + `expense-agent-client.ts`): Ảnh mờ/tương phản thấp timeout `30,241ms` trả `HTTP 500 INTERNAL_ERROR`.
- **`P1-03`** (`services/agent/app/reconciliation/document_extractor.py`): Ảnh xoay `180°` (`12.2s`) và ảnh dọc hẹp `420×1600` (`21.6s`) trích `0/8` trường; ảnh xoay `90°` sai 1 chữ số MST & `0/8` BBox.
- **`P1-04`** (`vercel.json`): Thiếu 4 HTTP security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).
- **`P1-05`** (`file-dropzone.tsx:133`, `AppSidebar.tsx:74`, `ExpensesListPage.tsx:681`, `ReviewQueuePage.tsx:369`, `AgentMonitorPanel.tsx:408`): 6 nhóm vi phạm WCAG 2.1 AA (`label` critical, `label-content-name-mismatch`, `nested-interactive`, `color-contrast`, `link-name`, `scrollable-region-focusable`).
- **`P1-06`** (`apps/api/src/modules/expenses/application/demo.service.ts:989-991`): Hardcode `sandboxRateLimitMax=12/15 phút/IP` và `evaluateRateLimit=30/60s/IP`, rủi ro lỗi `429` khi cả hội đồng dùng chung Wi-Fi NAT.
- **`P2-01`**: CI `BM10_SCAN_PNG_RISKY_MST` hụt `invoiceNumber` (`11/12`).
- **`P2-02`**: `#demo` `LCP = 3,580ms`.
- **`P2-03`**: `.github/scripts/load-core.cjs:108` gửi cứng MST `0100109106` → lỗi `409` khi `>1` VU.
- **`P2-04`**: `.github/scripts/verify-database-restore.cjs:16` so cứng `ordinal_position` → false-fail sau migration drop column.
- **`P2-05`**: `tests/e2e/navigation.spec.ts` bị cũ (6 route cũ, tiêu đề cũ).
- **`P2-06`**: `vat_csv` xuất thiếu UTF-8 BOM `\uFEFF`.
- **`P2-07`**: `PATCH /organization` validate Zod (`400`) trước check quyền (`403`); API thiếu `X-Frame-Options`.
- **`P2-08`**: `18` file ≥600 dòng; coverage thấp trên `mailer.service.js (16.18%)`, `document-storage.js (22.44%)`, `expenses.repository.js (27.61%)`.
- **`P2-09`**: `package.json` & `apps/api/package.json` còn ghi `"Multi-Tenant"`; cảnh báo deprecated `import fitz`.
- **`P3-01..04`**: Toast `• QUAN TRỌNG` che ô tổng tiền ở `1440×900`, dòng phụ NCC cắt nhẹ ở `OverviewPage`, job dọn Sandbox cũ, project Railway cũ `invoice-recon-ai`.

---

## 4. Ảnh Minh chứng Hiện trạng (`./evidence/`)

- ![Scan Viewer PDF 3 trang Baseline](./evidence/before_scan_viewer_pdf.png)
- ![Lỗi P0-01 trên iPhone/Safari WebKit Baseline](./evidence/before_webkit_iphone_403.png)
- ![Tổng quan Desktop 1440px Baseline](./evidence/before_overview_desktop.png)
- ![Tổng quan Mobile 390px Baseline](./evidence/before_overview_mobile.png)
- ![Firefox Desktop EN Baseline](./evidence/before_firefox_en.png)
- ![Demo Mobile 390px Baseline](./evidence/before_demo_mobile.png)

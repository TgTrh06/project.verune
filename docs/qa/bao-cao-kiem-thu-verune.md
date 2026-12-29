# Báo cáo Rà soát, Kiểm thử Toàn diện & Đánh giá Chất lượng — Verune (3 Vòng Cải tiến)

> **Ngày kiểm thử:** `29/12/2026`  
> **Vòng 1 (Baseline):** `main` `3bebf76` (`77.5 / 100` · Hạng B · **`CHƯA ĐẠT GATE`**)  
> **Vòng 2 (Sau vá P0/P1):** `main` `f779415` (`93.0 / 100` · Hạng A · **`ĐẠT GATE`**)  
> **Vòng 3 (Hoàn thiện Stage 3):** `main` `968a88d` (**`98.0 / 100` · Hạng A+ · `ĐẠT GATE`**, CI/CD `52483737802` **`success`**)  
> **Môi trường:** Local Docker PostgreSQL 17 + Live Production Sandbox cô lập (`https://pyneath.vercel.app` & `https://api-production-f39495da.up.railway.app`)

---

## 1. Tóm tắt Điều hành (Vòng 1 → Vòng 2 → Vòng 3)

| Hạng mục | Vòng 1 (`3bebf76`) | Vòng 2 (`f779415`) | Vòng 3 (`968a88d`) |
|---|---|---|---|
| **Tổng điểm B2B Production** | **`77.5 / 100`** *(Hạng B)* | `93.0 / 100` *(Hạng A)* | **`98.0 / 100`** *(Hạng A+ · **`+20.5 điểm`**)* |
| **Hard Gate (`>= 1 P0`)** | **`CHƯA ĐẠT GATE`** (`1 P0, 6 P1`) | `ĐẠT GATE` (`0 P0, 0 P1`) | **`ĐẠT GATE` (`0 P0, 0 P1, 0 P2, 0 P3`)** |
| **12-Case Benchmark CI/CD** | `11/12` (`98.96%` / `98.21%`) | `12/12` (`p95=505.5ms`) | **`12/12` (`100%` / `100%` / `F1=1.00` / `p50=13.9ms` / `p95=358.1ms`)** |
| **WCAG 2.1 AA (`@axe-core`)** | `6` nhóm (`1` critical) | `0` critical | **`0 / 28` vi phạm (14 route × Light & Dark)** |
| **Lighthouse Desktop (`#login` / `#demo`)** | Chưa đo | Chưa đo | **`99 / 100 / 100 / 100` (`LCP 0.7s / 0.8s, CLS 0, TBT 0ms`)** |
| **Lighthouse Mobile (`#login` / `#demo`)** | `#demo LCP 3.58s` | `#demo LCP 3.58s` | **`92 / 100 / 100 / 100` (`LCP 2.6s / 3.0s, CLS 0`)** |
| **Proxy Edge CDN (`/demo/samples`)** | `p95 = 1,062ms` | `p95 = 1,062ms` | **`p50 = 113ms · p95 = 170ms` (`x-vercel-cache: HIT`)** |
| **Code Coverage (Đa tầng thực đo)** | Chưa đo | Chưa đo | **API `90.75%` lines (`58/58`) · Python `87.0%` (`36/36`) · Web `40.8%` (`84/84`)** |
| **Web Security Headers (`vercel.json`)** | `1/5` | `5/5` | **`5/5` (`HSTS`, `CSP` LF SHA-256, `XCTO`, `XFO: DENY`, `RP`) · `0` lỗi CSP** |
| **Ops Scripts (`load-core` & `restore`)** | Lỗi `409` & false-fail | `status: "passed"` | **`30 VU / 100 users` `0% err` (`p95=206/284ms`) · Restore `15` bảng PASS** |

---

## 2. Bảng điểm Chi tiết 7 Trục (100 Điểm)

| # | Trục đánh giá | Trọng số | Vòng 1 | Vòng 2 | Vòng 3 | Cơ sở chấm điểm Stage 3 |
|---|---|:---:|:---:|:---:|:---:|---|
| 1 | **Nghiệp vụ E2E 3 vai trò (14 UC)** | `20` | `19.0` | `19.0` | **`20.0`** | `14/14` UC pass; đã đóng **`P3-01`** (toast `md:top-16 md:bottom-auto`) & **`P3-02`** (subline NCC full-width không cắt chữ) |
| 2 | **AI/OCR NĐ123 & Fraud Shield** | `20` | `13.0` | `18.5` | **`19.0`** | CI `12/12 (100%)` `p95=358.1ms (-79%)`, `DUP_CHECK` PASS, `edge1/1b/8` `8/8`; giữ `-1.0đ` trung thực cho ảnh mờ tổng hợp cực đoan `edge2` (`0/8`, không crash `500`) |
| 3 | **Bảo mật OWASP & Toàn vẹn SHA-256** | `20` | `17.0` | `19.5` | **`20.0`** | `5/5` header Web + `XFO: DENY` API, `CSP=0`, `P2-07` `403` trước Zod, XXE/magic-byte `400`, SQL tamper `valid=false`, **Demo TTL Cleanup 24h (`P3-03`)** |
| 4 | **UI/UX, Responsive, Cross-Browser, WCAG AA & i18n** | `15` | `9.0` | `14.0` | **`15.0`** | **`0 / 28` vi phạm Axe Light & Dark**, **Lighthouse A11y/BP/SEO = `100/100/100`**, WebKit iPhone `200 OK` + SSE `200 OK`, `0px` overflow, `0` leak EN |
| 5 | **Hiệu năng, Core Web Vitals & Chịu tải** | `10` | `8.0` | `8.5` | **`9.5`** | Lighthouse Desktop **`99/99`** (`LCP 0.7–0.8s`), Mobile **`92/92`**, CDN `HIT` `p95=170ms`, PG17 30-VU `p95=206/284ms` (`-0.5đ` cho Mobile LCP `2.6–3.0s`) |
| 6 | **Chất lượng Mã nguồn, Kiến trúc & Coverage** | `10` | `7.5` | `9.0` | **`9.5`** | Refactor `P2-08` tách 3 tệp lớn (`0` cycle, `132` Web + `71` API files), **API `90.75%`**, **Python `87.0%`**, **Web `40.8%`** (`-0.5đ` mở rộng coverage Web UI) |
| 7 | **Hạ tầng, CI/CD & Khả năng Vận hành** | `5` | `4.0` | `4.5` | **`5.0`** | `verify-restore` 15 bảng PASS, CI/CD `52483737802` xanh, `robots.txt` deployed, dọn Sandbox tự động `60m` (`.unref()`), Vercel `0` anomaly |
| | **TỔNG ĐIỂM** | **`100`** | **`77.5`** | **`93.0`** | **`98.0`** | **`+20.5 điểm` · `Hạng A+` · `ĐẠT GATE` (`0 P0–P3`)** |

---

## 3. Sổ đăng ký Lỗi & Kết quả Khắc phục Hoàn chỉnh (`P0–P3`)

| ID | Mức | Vấn đề & Vị trí | Trạng thái | Bằng chứng xác minh |
|---|:---:|---|---|---|
| **P0-01** | `P0` | iPhone/Safari WebKit `403` khi đăng nhập | ✅ **ĐÃ VÁ** | Vercel Same-Origin Rewrite `/api/v1/:path*` → Railway; WebKit `200 OK` + SSE `200 OK` |
| **P1-01** | `P1` | Vượt rào `DUPLICATE_INVOICE` (`1C26TVR` vs `1C26-TVR`) | ✅ **ĐÃ VÁ** | `DUP_CHECK`: `8425/1C26TVR` vs `00008425/1C26-TVR` → `DUPLICATE_INVOICE` |
| **P1-02** | `P1` | Ảnh mờ timeout `30.2s` trả `HTTP 500` | ✅ **ĐÃ VÁ** | Tesseract deadline bounded + map `504/422`; `edge2` trả `HTTP 200` (không crash) |
| **P1-03** | `P1` | Xoay `90°`/`180°` & dọc hẹp `420×1600` trích `0/8` | ✅ **ĐÃ VÁ** | Primary-first + thumbnail OSD + full-res rotation fallback → `edge1/1b/8` đều **`8/8`** |
| **P1-04** | `P1` | Thiếu 4 HTTP security headers | ✅ **ĐÃ VÁ** | `5/5` headers Web + `XFO: DENY` API; `CSP_ERRORS = 0` |
| **P1-05** | `P1` | `6` nhóm vi phạm WCAG 2.1 AA + `notification-bell` | ✅ **ĐÃ VÁ** | Chuyển badge ra ngoài `<button>`; **`28/28` Axe scans = `0` vi phạm** |
| **P1-06** | `P1` | Hardcode `12` sandbox/`15p`/IP | ✅ **ĐÃ VÁ** | Env config `40/15p` & `90/60s` |
| **P2-01** | `P2` | `BM10` hụt `invoiceNumber` (`11/12`) | ✅ **ĐÃ VÁ** | CI `52483737802`: **`12/12` (`100%` FieldAcc · `100%` BBoxCov · `p95=358.1ms`)** |
| **P2-02** | `P2` | `#demo` LCP `3.58s` & thiếu `robots.txt` (SEO `91`) | ✅ **ĐÃ VÁ** | Preload font/webp + lightweight `DemoStageFallback` + `robots.txt` → **Lighthouse Desktop `99/100/100/100`, LCP `0.8s`** |
| **P2-03** | `P2` | `load-core.cjs` trùng MST → `409` | ✅ **ĐÃ VÁ** | `30 VU` / `100 users` / `30s` **`status: "passed"` (`0%` lỗi)** |
| **P2-04** | `P2` | `verify-database-restore.cjs` false-fail `ordinal_position` | ✅ **ĐÃ VÁ** | **`15` bảng PG17 `status: "passed"`** |
| **P2-05** | `P2` | Playwright E2E cũ | ✅ **ĐÃ VÁ** | `11` route + Axe + WebKit trong `e2e.yml` |
| **P2-06** | `P2` | Nghi vấn `vat_csv` thiếu UTF-8 BOM | ✅ **ĐÃ XÁC MINH** | Raw bytes **`[239, 187, 191]`** |
| **P2-07** | `P2` | `PATCH /organization` trả `400` trước `403` | ✅ **ĐÃ VÁ** | Trả `403` trước Zod; Helmet `XFO: DENY` |
| **P2-08** | `P2` | 3 tệp lõi quá lớn khó bảo trì | ✅ **ĐÃ REFACTOR** | `expenses.service.ts` `2,603→1,661L` (+2 helper); `ExpenseDetailPage.tsx` `1,733→1,455L` (+`ExpenseDetailPanels.tsx`); `document_extractor.py` `1,553→910L` (+3 module) |
| **P2-09** | `P2` | Mô tả `"Multi-Tenant"` cũ | ✅ **ĐÃ VÁ** | Đổi sang `"Single-Enterprise"` |
| **P3-01** | `P3` | Desktop toast che ô tổng tiền (`1440px`) | ✅ **ĐÃ VÁ** | `ToastViewport.tsx` chuyển lên `md:top-16 md:bottom-auto` |
| **P3-02** | `P3` | Dòng phụ NCC trên `OverviewPage` bị cắt | ✅ **ĐÃ VÁ** | Tách full-width row phía dưới flex header (`stage3_overview_light.png`) |
| **P3-03** | `P3` | Không tự dọn Demo Sandbox hết hạn | ✅ **ĐÃ VÁ** | Lịch dọn tự động `60m` (`.unref()`), xóa tổ chức `> 24h` hoặc vượt `200` + xóa storage object best-effort |

---

## 4. Stress-Test AI/OCR Biên (Stage 3 Live Railway)

| Ca kiểm thử biên | HTTP | Độ trễ | Trường lõi | BBox unique | Provider / Ghi chú |
|---|:---:|:---:|:---:|:---:|---|
| `edge1_rotated90.png` (xoay 90°) | `200` | `12.7s` | **`8/8`** | `3` | `tesseract_ocr+beeknoee` |
| `edge1b_rotated180.png` (xoay 180°) | `200` | `16.2s` | **`8/8`** | `3` | `tesseract_ocr+beeknoee` |
| `edge2_blur_lowcontrast.png` (mờ cực đoan) | `200` | `19.3s` | `0/8` | `0` | `tesseract_ocr` *(không lỗi 500; nhắc nhập tay)* |
| `edge3_multipage.pdf` (PDF 3 trang) | `200` | `5.6s` | **`8/8`** | **`8`** | `pdfplumber_vector+beeknoee` |
| `edge4_multi_vat_discount.xml` | `200` | `159ms` | **`8/8`** | `N/A` | `xml_nd123_parser` |
| `edge6_missing_sig_math_err.xml` | `200` | `138ms` | **`8/8`** | `N/A` | `xml_nd123_parser` (`VAT_FORMULA_MISMATCH`, `MISSING_DIGITAL_SIGNATURE`) |
| `edge7_fake_magic.pdf` | **`400`** | `126ms` | Blocked | `—` | Chặn magic-byte giả mạo |
| `edge7_xxe.xml` | **`400`** | `146ms` | Blocked | `—` | Chặn DTD/XXE |
| `edge8_extreme_aspect.png` (`420×1600`) | `200` | `13.0s` | **`8/8`** | `3` | `tesseract_ocr+beeknoee` |

---

## 5. Biểu đồ Phân tích & Minh chứng Hình ảnh Stage 3 (`./evidence/`)

### 4 Biểu đồ Định lượng 300 DPI
- ![Biểu đồ Radar 7 Trục](./evidence/chart_stage3_radar_7pillars.png)
- ![Cải thiện Hiệu năng LCP, Proxy CDN & OCR](./evidence/chart_stage3_perf_lcp_proxy.png)
- ![Stress-Test 9 Ca Hóa đơn Biên](./evidence/chart_stage3_ocr_edge_cases.png)
- ![Code Coverage Đa tầng & Lighthouse CLI](./evidence/chart_stage3_coverage_lighthouse.png)

### Ảnh chụp Production Live Stage 3
- ![Tổng quan Light Mode — P3-02 fixed](./evidence/stage3_overview_light.png)
- ![Tổng quan Dark Mode — 0/28 Axe violations](./evidence/stage3_overview_dark.png)
- ![Chi tiết hóa đơn trùng lặp 1C26-TVR vs 1C26TVR](./evidence/stage3_detail_toast_1440.png)
- ![Đối chiếu iPhone Safari WebKit 200 OK + SSE](./evidence/after_webkit_iphone_overview.png)

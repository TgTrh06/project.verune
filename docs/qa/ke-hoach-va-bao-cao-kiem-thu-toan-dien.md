# Kế hoạch & Báo cáo Kiểm thử Toàn diện 6 Trụ cột — Verune

- **Phiên bản mã nguồn gốc:** `HEAD 38aa786` (nhánh `develop`, đồng bộ `main` `6f63cca`)
- **Ngày thực thi:** 31/12/2026
- **Môi trường:** **100% Local Full-Stack Docker** (`docker-compose.yml` + `docker-compose.qa.yml`) — tuyệt đối **không chạm Production** (`pyneath.vercel.app` / Railway) và **không chỉnh sửa** báo cáo ĐATN (`docs/bao-cao/Bao-cao-DATN-Trinh-Thanh-Tung-Verune.{docx,pdf}`).
- **Phương pháp:** Multi-agent Swarm song song (5 worker chuyên trách: `e2e-qa`, `pentest-sec`, `load-resilience`, `ai-chaos-qa`, `contracts-ci-qa`) → Triage lỗi gốc rễ → Vá mã nguồn & tái tạo Docker image → Tái kiểm chứng độc lập Trước/Sau.
- **Đánh giá xuất xưởng:** **Grade A+ (Đạt xuất xưởng có ghi chú P3)** — **`0` lỗi P0**, **`0` lỗi P1** còn tồn đọng, toàn bộ **lỗi P2 chức năng/bảo mật/chuỗi cung ứng đã khắc phục & tái kiểm chứng xanh** (đã vá thêm 1 CVE runtime HIGH mới phát sinh: `multer >=2.5.0`).

---

## 1. Phạm vi & Kiến trúc Môi trường Kiểm thử

| Thành phần | Dịch vụ / Image | Cổng Host Local | Vai trò |
| :--- | :--- | :--- | :--- |
| Web SPA | `verune-stack-web` (`nginx:1.27-alpine`) | `127.0.0.1:8080` | Giao diện React 19 + reverse proxy `/api/v1`, `/api/docs` |
| Core API | `verune-stack-api` (Node 22 + NestJS 11) | `127.0.0.1:8081` | REST API, RBAC, SoD, SHA-256 Audit Chain, Worker `SKIP LOCKED` |
| AI Agent | `verune-stack-agent` (Python 3.12 + FastAPI + Tesseract 5.5.0 `eng/osd/vie`) | `127.0.0.1:8090` | XML NĐ123, `pdfplumber`, OCR đa góc, Verify-and-Repair VLM, Fraud Shield |
| Cơ sở dữ liệu | `pgvector/pgvector:pg17` | `127.0.0.1:5434` | 14 bảng chuẩn hóa `public.*` + `drizzle.__drizzle_migrations` |
| Cache / Queue | `redis:7-alpine` | `127.0.0.1:6379` | Redis phụ trợ |
| Lưu trữ S3 | `cgr.dev/chainguard/minio:latest` | `127.0.0.1:9000` / `9001` | Bucket `verune-documents` (image cache nội bộ) |
| Mailpit SMTP | `axllent/mailpit:latest` | `127.0.0.1:1026` / `8026` | Bắt OTP 6 chữ số thật cho luồng quên mật khẩu |

**Cam kết an toàn:** Khóa `BEEKNOEE_API_KEY` chỉ được nạp trực tiếp trong bộ nhớ RAM cho **1 lượt** smoke test trực tiếp (`run_live_beeknoee_smoke.py`). Đã kiểm tra tự động: **0 lần xuất hiện** khóa đầy đủ lẫn tiền tố 10 ký tự trong toàn bộ báo cáo, JSON bằng chứng và git diff.

---

## 2. Ma trận Tổng hợp 6 Trụ cột (Trước → Sau sửa lỗi)

| Trụ cột | Nội dung chính | Trước sửa lỗi | Sau sửa lỗi | Trạng thái | Bằng chứng |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **1. E2E (3 vai trò)** | Playwright live specs (`auth-otp`, `ap-lifecycle`, `scan-bezier-nd123`, `vendor-portal`, `admin-audit-reports`), Mailpit OTP thật | `8/9` strict (`429` do share bucket `/auth/session`, lỗi `.mjs` MIME chặn PDF inline trên 3 trình duyệt) | **100% functional PASS** (`ap-lifecycle`, `scan-bezier-nd123`, `vendor-portal`, `admin-audit-reports` PASS; `auth-otp` isolated PASS `3.7s`; **5/5 trình duyệt `pdfInlineFailed: false`**) | **PASS** | [`e2e/`](evidence/full-suite/e2e/) |
| **2. Pentest & DAST** | OWASP 12 hạng mục + Docker OWASP ZAP Baseline (`Web` + `OpenAPI`) | OWASP `10 PASS / 2 WARN / 0 FAIL`; ZAP Web `1 High / 2 Medium / 6 Low`; ZAP API `0 H / 0 M / 0 L` | OWASP **`11 PASS / 1 WARN (P3 XFF :8081) / 0 FAIL`** (mục #11 PASS 4/4); ZAP Web **`0 High`** (`64 PASS, FAIL-NEW: 0`), còn 2 ghi chú CSP chủ đích (`https:` / `unsafe-inline`); ZAP API **`0 H / 0 M / 0 L` (`120 PASS`)** | **PASS (Ghi chú P3)** | [`security/`](evidence/full-suite/security/) |
| **3. Load, Concurrency & Restore** | Docker `grafana/k6` (`20→50→100 VU`), PG17 `SKIP LOCKED` 20 upload, Lease-90s, `pg_dump`/`pg_restore` | k6 `2,686` req (`42.3 RPS`), `0%` lỗi, `p50=465.5ms`, `p95=1,764.6ms`, `p99=2,486.0ms`; Lease recovery reset `attempts=1`; Restore `15/15` bảng | k6 **`4,949` req (`80.45 RPS`, +90%)**, `0.00%` lỗi (`9,890/9,890` checks), **`p50=52.1ms`**, **`p95=688.7ms`**, **`p99=1,090ms` (PASS `<1.5s`)**; `SKIP LOCKED` `20/20` (`924ms`, `0` deadlock); **`attemptsResetDetected: false`**, **`wasReclaimedDespiteExhausted: false`** | **PASS (Ghi chú P3)** | [`load/`](evidence/full-suite/load/) |
| **4. AI Chaos & OCR** | Mock VLM Chaos (429→R2, CB 120s, malformed JSON, Prompt Injection), OCR đối kháng, Benchmark `--strict`, 1 call Live Beeknoee | Pytest `57/60` (`DEF-AI-01` `forceVlm=True` ghi đè MST/tổng tiền); Benchmark standalone `12/12` (`p95=1,201.7ms`); Live smoke `8/8` (`8.7s`) | Pytest **`60/60 PASS`** (`25.64s`, gồm `test_case_d3` & xoay `90°`); Benchmark **`12/12 PASS`** (`FieldAcc=100%`, `BBoxCov=100%`, `FraudF1=1.00`, `p50=29.4ms`, **`p95=636.8ms`**); Live smoke **`8/8`** (không lộ key) | **PASS** | [`ai-chaos/`](evidence/full-suite/ai-chaos/) |
| **5. Cross-Browser, Responsive, A11y & Lighthouse** | 5 Playwright projects (`chromium`, `firefox`, `webkit`, `Pixel 7`, `iPhone 13`), Axe WCAG 2.1 AA, Lighthouse | `0` overflow; Axe `77/77` `0` lỗi; Lighthouse `#login` Perf **`55`**, `#demo` Perf **`60`** (thiếu `gzip`) | `0` overflow; Axe **`74/75` `0` lỗi** (1 ghi chú Safari `scrollable-region-focusable` trên `/#settings/account`); Lighthouse **`#login` Perf `88` (+33)** / A11y `100` / BP `100` / SEO `100`; **`#demo` Perf `79` (+19)** / A11y `100` / BP `100` / SEO `100` | **PASS (Ghi chú P3)** | [`e2e/`](evidence/full-suite/e2e/) |
| **6. Contracts, Migrations & Regression** | Zod v4 ↔ Pydantic v2, Migration PG17 `0001→0006` x2, `lint`, `test:tooling`, `web`, `api`, `audit:security` | `schema-parity` `27/27`; `migration` `20/20`; `lint`/unit PASS; **`audit:security` FAIL** (`js-yaml` high, `glob` mod/low) | `schema-parity` **`27/27 PASS`**; `migration` **`20/20 PASS`**; `lint` **PASS**; `tooling` **`14/14`**; `web` **`87/87 + 2/2`**; `api` **`60/60 + 3/3`**; **`audit:security` EXIT 0 (`high: 0, critical: 0, unknown: []`)** | **PASS** | [`contracts/`](evidence/full-suite/contracts/) |

---

## 3. Chi tiết Bảo mật (Trụ cột 2 — OWASP 12 Hạng mục & ZAP)

### 3.1. Bộ kiểm thử tự động OWASP 12 hạng mục (`tests/security/owasp-pentest.spec.mjs`)
- **#1 Cookie Flags & Session Revocation — PASS:** `VERUNE_SESSION` đặt `HttpOnly; SameSite=Lax; Path=/`; đổi mật khẩu thu hồi phiên khác (`200/401`); vô hiệu hóa user thu hồi ngay phiên hiện hành và chặn đăng nhập lại (`401/401`).
- **#2 CSRF Enforcement — PASS:** thiếu/sai `X-XSRF-TOKEN`, header thay thế `x-csrf-token`, hoặc `Origin` lệch đều bị chặn `403`; token + `Origin` hợp lệ trả `201`.
- **#3 Forgot-Password Anti-Enumeration & OTP Lockout — PASS:** phản hồi `200` giống hệt giữa email tồn tại và không tồn tại; bắt OTP 6 chữ số thật qua Mailpit (`:8026`); 5 lần sai khóa OTP (`too_many_attempts`), OTP thật sau đó bị từ chối `400`.
- **#4 Rate Limiting — WARN (Ghi chú P3):** `POST /auth/login` và `POST /auth/forgot-password` đều khóa `429` đúng ở request thứ **21**. Lưu ý P3: nếu truy cập thẳng cổng API `:8081` (bỏ qua Nginx) khi `API_TRUST_PROXY=true`, xoay header `X-Forwarded-For` có thể tách bucket (an toàn khi `:8081` đặt sau reverse proxy duy nhất trên mạng nội bộ).
- **#5 Cross-Org IDOR — PASS:** Org B truy cập/sửa/xóa tài nguyên Org A đều nhận `404` và danh sách cách ly hoàn toàn.
- **#6 Cross-Vendor IDOR & RBAC Escalation — PASS:** Vendor 2 → Vendor 1 nhận `403`; Accountant/Vendor truy cập `/admin/*`, `/audit-events`, `/expenses/dashboard`, `/reports/*`, `/fraud-alerts` đều `403`.
- **#7 Magic-Byte, Polyglot & Oversize Upload — PASS:** MZ/HTML/`<script>`/`GIF89a` giả dạng `.pdf`/`.png`/`.xml`/`.exe` đều bị chặn `400`; tệp `26 MB` trả `413` ở cả Nginx lẫn API.
- **#8 XML DTD/ENTITY & Image Dimension — PASS:** `<!DOCTYPE>`/`<!ENTITY>` (UTF-8, UTF-16LE, UTF-16BE) trả `400` ở cả API và Agent; PNG `7000×7000` (49 MP) trả `422` an toàn, không `500`.
- **#9 SQLi, Filter Injection & Prototype Pollution — PASS:** toàn bộ probe SQLi và `__proto__` an toàn (`200`/`400`), không lộ stack/SQL, dữ liệu nguyên vẹn.
- **#10 CSV Formula Injection & UTF-8 BOM — PASS:** cả 5 file CSV (MISA, VAT, Vendor Report, Vendor Statements, Audit Events) đều có BOM `[0xEF, 0xBB, 0xBF]` và thoát công thức `=`, `+`, `@` bằng dấu `'`.
- **#11 Security Headers & CSP — PASS (sau sửa lỗi):** cả 4 bề mặt (`/`, `/api/v1/auth/session`, `/api/docs`, `/health/ready`) đều có đầy đủ 5 header chuẩn: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`.
- **#12 Agent Fail-Closed Internal Secret — PASS:** cả 5 endpoint `/internal/v1/*` đều trả `401` khi thiếu/sai `x-agent-internal-secret`, `200` khi đúng.

### 3.2. OWASP ZAP 2.17.1 (Docker `zaproxy/zap-stable:latest`)
- **Web Baseline (`zap-report.json`):**
  - Trước sửa lỗi: `High=1` (`20020` `nginx/1.27.5`), `Medium=2` (`10038` CSP, `10020` Anti-clickjacking), `Low=6`, `Info=2`.
  - Sau sửa lỗi: **`High=0`** (`20020` đã PASS nhờ `server_tokens off;`), **`FAIL-NEW: 0`**, **`64/64 PASS`**. Còn 2 ghi chú `Medium 10055` chủ đích (`img-src https:` và `style-src 'unsafe-inline'` cho React/Tailwind) và 1 `Low 90004` (`COEP` chưa bật để đảm bảo tương thích `pdf.js` & font).
- **API OpenAPI Passive (`zap-api-report.json`):** **`0 High / 0 Medium / 0 Low / 3 Info` (`120/120 PASS`)**.

---

## 4. Chi tiết Hiệu năng, Đồng thời & Khôi phục DB (Trụ cột 3)

### 4.1. Docker `grafana/k6` Spike (`20 → 50 → 100 → 0 VU`, 60s)

| Chỉ số | Trước sửa (`API_DB_POOL_MAX=5`, list unbounded) | Sau sửa (`API_DB_POOL_MAX=20`, `.limit(500)`) | Cải thiện |
| :--- | :---: | :---: | :---: |
| Tổng request / Throughput | `2,686` (`42.32 RPS`) | **`4,949` (`80.45 RPS`)** | **+90.1%** |
| Tỷ lệ lỗi HTTP | `0.00%` (`5,364/5,364`) | **`0.00%` (`9,890/9,890`)** | Giữ chuẩn |
| `http_req_duration` p50 | `465.51 ms` | **`52.13 ms`** | **8.9× nhanh hơn** |
| `http_req_duration` avg | `610.71 ms` | **`180.32 ms`** | **3.4× nhanh hơn** |
| `http_req_duration` p95 | `1,764.55 ms` | **`688.69 ms`** | **2.6× nhanh hơn** |
| `http_req_duration` p99 | `2,486.03 ms` | **`1,090.00 ms`** *(PASS `<1.5s`)* | **2.3× nhanh hơn** |
| `POST /expenses` med / p95 | `1,136.51 ms` / `4,629.89 ms` | **`143.86 ms` / `2,400.00 ms`** | **7.9× / 1.9×** |

*Ghi chú kỹ thuật:* Phần đuôi `POST /expenses p95=2.4s` ở mức tải 100 VU đến từ khóa `pg_advisory_xact_lock(hashtext(organizationId))` trong `appendAuditEvent()` — đây là đánh đổi kiến trúc **chủ đích** để bảo toàn thứ tự chuỗi băm SHA-256 kiểm toán không bị rẽ nhánh khi ghi đồng thời.

### 4.2. PG17 `SKIP LOCKED` Concurrency & Lease Recovery (`tests/load/skip-locked-concurrency.mjs`)
- **20 upload đồng thời (15 XML + 5 PDF):** `20/20` HTTP `202` (`430ms`), `20/20` `completed` (`924ms`, tổng `1,354ms`; giảm từ `2,220ms`), `job p50=53ms`, `p95=118ms`, `0` lỗi, `0` kẹt, `0` duplicate job, `0` PG deadlock.
- **Khôi phục Lease 90s (`attempts=1 < 3`, `locked_until=-120s`):** khôi phục thành công → `completed` sau `4,762ms`, `finalAttempts=2`, **`attemptsResetDetected: false`**.
- **Job đã chạm trần (`attempts=3 == maxAttempts=3`, `locked_until=-120s`):** tự chuyển **`finalStatus: "failed"`**, `finalAttempts=3`, `finalLockedBy: null`, **`wasReclaimedDespiteExhausted: false`**.
- **Backup & Restore (`verify-database-restore.cjs`):** `pg_dump -Fc` (`82,485 bytes`) → `pg_restore` vòng lặp 2 DB tạm → **Exit 0 (`15` bảng khớp toàn vẹn)**, đã xóa DB tạm.

---

## 5. Chi tiết AI Chaos, OCR Đối kháng & Live Beeknoee Smoke (Trụ cột 4)

- **Pytest đầy đủ (Tesseract 5.5.0 `eng/osd/vie` trong `verune-stack-agent`):** **`60/60 PASS`** trong `25.64s` (sau sửa `DEF-AI-01` & `DEF-AI-04`).
- **Benchmark 12 ca `--strict` (standalone):** **`12/12 PASS`** | `FieldAcc=100.00%` (ngưỡng `≥95%`) | `BBoxCov=100.00%` (ngưỡng `≥90%`) | `FraudF1=1.0000` (`P=1.00, R=1.00`) | `p50=29.4ms`, **`p95=636.8ms`** (ngưỡng `<2,500ms`).
- **Chaos Mock VLM (`test_chaos_vlm.py`):**
  - Case A (R1 `429` → leo thang R2): **PASS** (khôi phục `8/8`).
  - Case B (2 lỗi liên tiếp / timeout → mở CB `120s`): **PASS** (short-circuit `<50ms`, fallback HTTP `200`, Prometheus cập nhật).
  - Case C (5 payload rác / HTML 502): **PASS** (không crash, HTTP `200`).
  - Case D1/D2/D3 (Prompt Injection + Fraud Shield + `forceVlm=True` hijacked R1): **PASS** — MST hợp lệ Mod-11 và tổng tiền regex-locked không bị ghi đè sai.
- **OCR Đối kháng (`test_adversarial_ocr.py`):** PASS trên xoay `90°`, `180°`, nghiêng `-3.5°` + nếp gấp (`ILLUMINATION_FLATTENED` + `AUTO_DESKEWED_*`), ảnh mờ cực thấp tương phản, khung hẹp `420×1600`, và PDF 6 trang early-stop.
- **1 lượt Live Beeknoee Smoke (`run_live_beeknoee_smoke.py`):** trên bản scan nếp gấp/nghiêng `-3.5°` (`forceVlm=True`), mô hình `bee-tok/gemini-3.5-flash` đạt **`8/8` trường khớp**, `overallConfidence=0.875`, `latencyMs=8,738.45`, `tokens=1,547` (`1,356+191`), **0 lộ API key**.

---

## 6. Sổ theo dõi Lỗi (Defect Register)

| Mã lỗi | Mức | Mô tả & Gốc rễ (`file:line`) | Cách khắc phục | Trạng thái sau tái kiểm chứng |
| :--- | :---: | :--- | :--- | :---: |
| **`DEF-E2E-01`** | **P1** | `apps/web/nginx.conf` thiếu MIME `.mjs → application/javascript`, khiến `pdf.worker.min-*.mjs` trả `octet-stream` làm hỏng xem PDF inline/BBox/Bezier trên Chromium, Firefox, Mobile Chrome | Thêm block `location ~* \.mjs$` với `types { } default_type application/javascript;` + `immutable` + header bảo mật | **ĐÃ VÁ** (`pdfInlineFailed: false` 5/5 trình duyệt) |
| **`SEC-01` / `SEC-02`** | **P2** | `apps/web/nginx.conf` lộ version `nginx/1.27.5` (`ZAP 20020`/`10036`) & thiếu CSP + 5 header bảo mật SPA (`ZAP 10038`/`10020`/`10021`/`10063`) | Thêm `server_tokens off;`, đầy đủ 6 header bảo mật + CSP (gồm cả hash SHA-256 LF & CRLF của theme script) | **ĐÃ VÁ** (`OWASP #11 PASS`, `ZAP High=0`) |
| **`DEF-AI-01`** | **P2** | `document_extractor.py`: khi `forceVlm=True`, vòng R1 gọi `_merge_vlm_payload(..., force_overwrite=True)` không kiểm tra hồi quy audit lỗi → VLM bị prompt-injection có thể ghi đè `sellerTaxCode`/`totalVnd` | Khóa MST Mod-11 kể cả khi `force_overwrite=True`; nếu `len(audit_cand_r1) > len(audit_before)` thì fallback về merge không ghi đè | **ĐÃ VÁ** (`pytest 60/60 PASS`, gồm `test_case_d3`) |
| **`LOAD-02`** | **P2** | `expenses.repository.ts:873` không lọc `attempts < max_attempts` / không tăng `attempts`; `expenses.service.ts:895` reset `attempts=1` mỗi khi claim lại lease hết hạn | Tự `failed` các job hết lease có `attempts >= max_attempts`; lọc `attempts < max_attempts` + tăng nguyên tử `attempts + 1`; dùng `startAttempt = Math.max(1, job.attempts || 1)` | **ĐÃ VÁ** (`attemptsResetDetected: false`, `wasReclaimedDespiteExhausted: false`) |
| **`LOAD-01`** | **P2** | `api-config.ts:22` mặc định `API_DB_POOL_MAX=5` và `expenses.repository.ts:586` `listExpenses()` không giới hạn dòng | Nâng `API_DB_POOL_MAX` mặc định `5 → 20` (cả `docker-compose*.yml`) và thêm `.limit(500)` cho `listExpenses()` | **ĐÃ VÁ** (k6 RPS **+90%**, `p99=1,090ms PASS`) |
| **`DEF-E2E-02` / `LOAD-03`** | **P2** | `identity.service.ts:502` dùng chung bucket `20/60s/IP` cho cả `GET /auth/session` và `POST /auth/login` | Tách bucket `session:<ip>` (`120/60s`) khỏi `auth:<ip>` (`20/60s`); cập nhật `identity.test.ts` kiểm chứng cả 2 | **ĐÃ VÁ** (`api test 60/60`, `ap-lifecycle PASS`) |
| **`CTR-001`** | **P2** | `pnpm audit:security` exit `1` do `js-yaml@4.3.2` (high), `glob@13.0.6` (mod/low) và phát sinh thêm runtime HIGH `multer@2.4.0` (`GHSA-q7qp-rjg7-q26m`) | Override `js-yaml >=4.3.3` & **`multer >=2.5.0`** trong `package.json`; thêm 2 ngoại lệ dev-only `glob@13.0.6` vào `audit-exceptions.json` | **ĐÃ VÁ** (`audit:security` exit `0`, `0` high/critical) |
| **`DEF-E2E-04`** | **P3** | `apps/web/nginx.conf` chưa bật `gzip`, kéo Lighthouse Perf xuống `55`/`60` | Bật `gzip on;` (`comp_level 6`) cho JS/CSS/JSON/SVG/XML | **ĐÃ VÁ** (Lighthouse **`88`/`79`**) |
| **`DEF-E2E-03`** | **P3** | `apps/web/src/shared/auth/auth.ts` ghi `console.error` cho HTTP `401` sai mật khẩu mong đợi | Thêm `AuthRejectedError` nội bộ để không log `console.error` cho lỗi HTTP 4xx xác thực mong đợi | **ĐÃ VÁ** (`auth-otp` Firefox sạch console) |
| **`DEF-AI-04`** | **P3** | `document_extractor.py` vẫn ghi `pymupdf_tesseract_ocr+...` dù thiếu Tesseract | Đổi nhãn thành `pymupdf_fallback+...` khi có `TESSERACT_UNAVAILABLE` | **ĐÃ VÁ** |
| **`CFG-01` / `DEF-AI-03`** | **P3** | Lệch enum `BEEKNOEE_MODEL` ở `api-config.ts:67` và sai tên biến `BEEKNOEE_DEEP_MODEL` ở compose | Đồng bộ `BEEKNOEE_MODEL` & `BEEKNOEE_REPAIR_MODEL` giữa `api-config.ts`, `docker-compose.yml`, `docker-compose.qa.yml` | **ĐÃ VÁ** |
| **`SEC-03`** | **P3** | API thiếu header `Permissions-Policy` | Bổ sung trong `apps/api/src/platform/http/configure-http.ts` | **ĐÃ VÁ** |
| **`SEC-04`** | **P3** | Direct `:8081` với `API_TRUST_PROXY=true` cho phép xoay `X-Forwarded-For` | Ghi chú vận hành: không mở công khai `:8081` ở Production (luôn đi qua reverse proxy duy nhất) | Tồn đọng vận hành P3 |
| **`SEC-05`** | **P3** | Base image `apps/web/Dockerfile` còn ghim `nginx:1.27-alpine` (đã ẩn version bằng `server_tokens off;`) | Khuyến nghị nâng `nginx:1.28-alpine` khi phát hành bản Docker self-hosted kế tiếp | Tồn đọng P3 |
| **`A11Y-01`** | **P3** | Safari Axe báo `scrollable-region-focusable` trên `#main-content` ở `/#settings/account` (light, 1/75 audit) | Cân nhắc thêm `tabIndex={0}` trên vùng cuộn chính hoặc giữ nguyên nếu kiểm thử VoiceOver không gặp vướng | Tồn đọng P3 |
| **`DEF-AI-02` / `CTR-002..005`** | **P3** | Timeout OSD xoay `90°` im lặng dưới tải CPU nặng; `expense-agent-client.ts` bỏ `warnings`/`fieldsChecked`; 27 cảnh báo siết chặt `ge/le` ở Pydantic; `infrastructure-and-cleanup.test.ts` cần DB đã migrate; PG17 `template1` lệch collation cục bộ (`2.36` vs `2.41`) | Ghi nhận rõ trong bằng chứng từng trụ cột để tinh chỉnh dần ở backlog chất lượng | Tồn đọng P3 |

---

## 7. Hướng dẫn Tái lập & Tích hợp CI

Các lệnh npm đã được gắn trực tiếp vào `package.json`:

```powershell
# Khởi động stack QA local (cổng Mailpit 1026/8026, Agent 8090, API 8081, Web 8080)
docker compose -f docker-compose.yml -f docker-compose.qa.yml up --build -d --wait

# Từng trụ cột
pnpm test:contracts          # Zod v4 <-> Pydantic v2 + PG17 migrations idempotency
pnpm test:security           # OWASP 12-category pentest suite
pnpm test:load:concurrency   # PG17 SKIP LOCKED 20-upload + Lease-90s recovery
pnpm test:load:k6            # Docker grafana/k6 staged spike (tests/load/run-k6.mjs)
pnpm test:chaos              # Agent chaos VLM + adversarial OCR pytest
pnpm test:e2e:full           # Playwright 5-browser live E2E & Axe WCAG AA
pnpm audit:security          # Supply-chain audit (high/critical/unknown = 0)
pnpm test:qa:all             # Chuỗi kiểm thử tổng hợp (lint + unit + audit + contracts + security + e2e)

# Quét OWASP ZAP Baseline (Web + OpenAPI)
powershell -ExecutionPolicy Bypass -File tests/security/run-zap-baseline.ps1

# Tắt sạch stack QA sau khi hoàn tất (không đụng container khác)
docker compose -f docker-compose.yml -f docker-compose.qa.yml down
```

**CI GitHub Actions ([`.github/workflows/e2e.yml`](../../.github/workflows/e2e.yml)):** đã bổ sung service `mailpit` và nối tự động các bộ kiểm thử xác định nhanh gồm `pytest` (`test_chaos_vlm.py`, `test_adversarial_ocr.py`, `test_agent_accuracy_and_monitor.py`), `schema-parity.mjs`, `owasp-pentest.spec.mjs` và đầy đủ 5 spec Playwright 3 vai trò (`auth-otp`, `ap-lifecycle`, `scan-bezier-nd123`, `vendor-portal`, `admin-audit-reports`).

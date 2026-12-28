# 01. Kiến trúc hệ thống Verune

Verune được xây dựng theo kiến trúc **Modular Monolith 4 tầng** dành cho **1 doanh nghiệp bên mua (Single-Enterprise B2B Accounts Payable)**, ưu tiên tính nhất quán dữ liệu, bảo mật fail-closed, tốc độ phản hồi nhanh và khả năng quan sát định lượng.

## Tổng quan 4 tầng kiến trúc

1. **Tầng trình diễn (`apps/web` — Vercel Production)**
   - React 19 + Vite 7 + Tailwind CSS 4 + Motion + Song ngữ **VI/EN** (frozen singleton `I18N_VI`/`I18N_EN`).
   - Chia gói tối ưu: gói khởi đầu `#login` chỉ **`~59,7 kB` gzip** (`< 100 KB`); `pdfjs-dist`, `DocumentScanViewer` và `FieldConnectorOverlay` được tải động (lazy).
   - **SWR View Cache** (`25s` freshness) kết hợp `AbortController` và thông báo **SSE thời gian thực**.
   - **Interactive Scan Viewer** dùng chung cho cả `#expenses/:id` và `#demo` Workbench `52/48` (PDF Canvas, Ảnh Zoom và XML NĐ123 có dây nối **SVG Cubic Bezier 2 chiều**).

2. **Tầng API lõi & điều phối (`apps/api` — Railway)**
   - NestJS 11 chia mô-đun rõ ràng (`identity`, `preferences`, `expenses`) được kiểm chứng bằng `apps/api/scripts/check-boundaries.cjs`.
   - Upload chứng từ **đi qua endpoint multipart xác thực của API** (`POST /api/v1/expenses/:id/invoices/upload`) để loại bỏ lỗi CORS từ S3 bên thứ ba, kiểm tra magic bytes và băm SHA-256 phía máy chủ.
   - **Phân tách nhiệm vụ (SoD)**, hạn mức tự duyệt Kế toán, quy trình đặt lại mật khẩu **OTP 6 số** (anti-enumeration + khóa sau 5 lần sai).
   - **Xuất báo cáo Pure-Node OOXML `.xlsx`** (không CVE từ thư viện ngoài) gồm Bảng kê GTGT TT80, Tuổi nợ AP Aging và mẫu định khoản MISA CSV.

3. **Tầng tác tử AI/OCR (`services/agent` — Railway)**
   - Python 3.12 + FastAPI bảo vệ bằng `x-agent-internal-secret` (fail-closed HTTP `503` khi thiếu cấu hình).
   - **Pipeline trích xuất lai 3 tầng (Deterministic-first)**:
     - **XML NĐ123/TT78**: `lxml` chống XXE, đọc chữ ký số `<DSCKS>`, chiết khấu `<TTCKTMai>` và phí `<TPhi>`.
     - **PDF Vector**: `pdfplumber` bóc tách text, bảng hàng hóa và tọa độ từng từ chuẩn hóa `[0..1]`.
     - **PDF/Ảnh Scan**: PyMuPDF `200 DPI` (dừng sớm đa trang tối đa 4 trang), chặn ảnh bom `40 MP`, phóng to ảnh nhỏ `< 1200px` (`LANCZOS`), `autocontrast` + `UnsharpMask`, Tesseract `vie+eng` (`--oem 3 --psm 6`, dự phòng `--psm 4`).
   - **Smart-Skip VLM + Circuit Breaker `120s`**: Bỏ qua LLM hoàn toàn khi đủ 8 trường `≥ 0,85`; khi thiếu/mờ mới gửi yêu cầu sửa lỗi có mục tiêu (targeted repair) qua pool `httpx.Client` (`Beeknoee → OpenRouter → OpenAI → Deterministic`, ngân sách `6s/9s`), khóa không ghi đè regex `≥ 0,90` và hậu kiểm định dạng trước khi nhận.
   - **SHA-256 LRU Cache** (`TTL 5 phút`, tối đa `128` mẫu) và **AgentTelemetry** (ring buffer `200` mẫu độ trễ, `30` trace gần nhất).
   - **Fraud Shield 5 luật luôn bật**: `MST_CHECKSUM_INVALID`, `MST_WATCHLIST_HIT`, `VAT_FORMULA_MISMATCH` (`TTCKTMai`/`TPhi`-aware), `MISSING_DIGITAL_SIGNATURE`, `DUPLICATE_INVOICE` (SHA-256 + chuẩn hóa số 0 đầu).

4. **Tầng dữ liệu & hàng đợi (PostgreSQL 17 + Object Storage)**
   - **14 bảng chuẩn hóa** qua migration `0001→0006`.
   - **Hàng đợi trích xuất bền bỉ `FOR UPDATE SKIP LOCKED`** (`extraction_jobs`): worker pool giới hạn đồng thời `2`, khóa thuê `90s` tự thu hồi job treo khi khởi động lại API, tự động thử lại tối đa `3` lần — không phụ thuộc message broker bên ngoài.
   - **Object Storage lai**: S3/Tigris trên Production với fallback lưu trữ cục bộ an toàn.
   - **Chuỗi kiểm toán SHA-256**: khóa tuần tự `prev_hash → event_hash` phát hiện ngay mọi chỉnh sửa trái phép trong lịch sử.

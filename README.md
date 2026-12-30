# Verune — Công cụ Quản lý Hóa đơn Điện tử Đầu vào Tích hợp AI Hỗ trợ Đối chiếu & Cảnh báo Bất thường

> **Đồ án Tốt nghiệp (EPU · 2026):** *Nghiên cứu và xây dựng công cụ quản lý hóa đơn điện tử đầu vào tích hợp AI hỗ trợ đối chiếu và cảnh báo bất thường*

Verune là công cụ **Quản lý hóa đơn điện tử đầu vào & công nợ phải trả (Accounts Payable)** cho doanh nghiệp bên mua tại Việt Nam, hỗ trợ trọn vẹn vòng đời hóa đơn điện tử chuẩn **Nghị định 123/2020/NĐ-CP & Thông tư 78/2021/TT-BTC** với **Fraud Shield 5 luật luôn bật**, **màn hình quét tài liệu tương tác kèm dây nối SVG Cubic Bezier 2 chiều**, **AI/OCR lai Deterministic-first + Smart-Skip VLM**, **bảng kê GTGT khấu trừ TT80 / xuất Excel MISA**, **chuỗi kiểm toán bất biến SHA-256** và **giám sát AI Monitor + Benchmark 12 ca chuẩn Việt Nam**.

- **Production Web:** https://pyneath.vercel.app
- **Production API & OpenAPI 3.1:** https://api-production-f39495da.up.railway.app/api/docs

## Kiến trúc & Ngăn xếp Công nghệ

| Tầng | Thư mục | Công nghệ chính | Triển khai |
| --- | --- | --- | --- |
| **Web Frontend** | `apps/web` | React 19, Vite 7, Tailwind CSS 4, Motion, `pdfjs-dist` (lazy), SVG Bezier Scan Viewer, Song ngữ VI/EN | Vercel Production |
| **API Modular Monolith** | `apps/api` | NestJS 11, Drizzle ORM, OpenAPI 3.1, Pure-Node OOXML `.xlsx`, SSE thời gian thực | Railway |
| **AI/OCR Agent** | `services/agent` | Python 3.12, FastAPI, `lxml` (XXE-safe), `pdfplumber`, PyMuPDF, Tesseract `vie+eng`, Smart-Skip VLM, Circuit Breaker `120s`, Cache LRU SHA-256 | Railway |
| **Shared Contracts** | `packages/contracts` | Zod v4 schemas & TypeScript DTOs dùng chung | Monorepo Workspace |
| **Dữ liệu & Hàng đợi** | PostgreSQL 17 | **14 bảng chuẩn hóa** (`0001→0006`), hàng đợi bền bỉ `FOR UPDATE SKIP LOCKED`, lưu trữ tệp S3/Local | Railway |

## Điểm nổi bật kỹ thuật & nghiệp vụ

1. **Đối chiếu hóa đơn lai 3 định dạng (`XML NĐ123`, `PDF Vector`, `PDF/PNG Scan`)**: Trích xuất đủ 8 trường cốt lõi kèm tọa độ Bounding Box chuẩn hóa `[0..1]`, hỗ trợ tiền xử lý ảnh (upscale `< 1200px`, `autocontrast`, `UnsharpMask`), gộp khung nhiều token (ngày dài tiếng Việt, MST có khoảng trắng) và suy luận VAT an toàn (`0%/5%/8%/10% ±2đ`).
2. **Interactive Scan Viewer & Dây nối Bezier 2 chiều (`#expenses/:id` & `#demo`)**: Tia quét laser Vero Aqua `1,2s`, lớp phủ 8 trường trên cả **PDF Canvas**, **Ảnh Zoom** và **XML NĐ123**, hover/focus 2 chiều nối trực tiếp bằng SVG Cubic Bezier.
3. **Fraud Shield 5 luật luôn bật**: `MST_CHECKSUM_INVALID` (mod-11 TT105), `MST_WATCHLIST_HIT`, `VAT_FORMULA_MISMATCH` (hỗ trợ chiết khấu `<TTCKTMai>` & phí `<TPhi>` không báo động giả), `MISSING_DIGITAL_SIGNATURE` (`<DSCKS>`), `DUPLICATE_INVOICE` (SHA-256 + chuẩn hóa số 0 đầu).
4. **Quy trình Kế toán AP & Kiểm toán doanh nghiệp**: 3 vai trò (`Admin ⊃ Accountant`, `Vendor`), Phân tách nhiệm vụ (SoD), hạn mức tự duyệt, bình luận giải trình, thông báo SSE ưu tiên, **Bảng kê GTGT khấu trừ TT80**, **Tuổi nợ AP Aging**, **Dự báo dòng tiền**, **Xuất Excel MISA (`.xlsx`)**, và **Chuỗi băm SHA-256** chống sửa đổi.
5. **AI Monitor chỉ đọc (`#settings/monitor`) & Benchmark 12 ca**: Theo dõi sức khỏe Tesseract, Circuit Breakers, tỷ lệ Smart Skip, Cache Hit, độ chính xác lần đầu từ PostgreSQL, 30 trace gần nhất và chạy kiểm định **Benchmark 12 ca chuẩn Việt Nam** trực tiếp 1 chạm (đồng thời gác cổng CI `--strict`).

## Tài liệu dự án

- [01. Kiến trúc hệ thống](docs/01-architecture.md)
- [02. Đặc tả API & Mô hình dữ liệu 14 bảng](docs/02-api-and-data-model.md)
- [03. Cài đặt, Vận hành & Demo Sandbox](docs/03-setup-and-demo.md)
- [Kịch bản Demo Live & Bộ Q&A Phản biện Hội đồng](docs/bao-cao/kich-ban-demo-va-qa-hoi-dong.md)
- [Slide báo cáo bảo vệ EPU](docs/bao-cao/slide-verune-epu.html)

## Kiểm thử nhanh cục bộ

```powershell
# Kiểm tra kiểu, ranh giới kiến trúc và build toàn workspace
pnpm.cmd lint
pnpm.cmd build

# Chạy kiểm thử Web (Vitest), API và Tooling
pnpm.cmd --filter @verune/web test
pnpm.cmd --filter @verune/api test
pnpm.cmd test:tooling

# Chạy kiểm thử Python Agent & 12-case Benchmark
$env:PYTHONPATH="services/agent"
$env:AGENT_LLM_MODE="deterministic"
pytest services/agent/tests -v
python -m app.reconciliation.benchmark --strict
```

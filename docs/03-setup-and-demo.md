# 03. Cài đặt, Vận hành & Demo Sandbox

## Biến môi trường chính

Sao chép `.env.example` và `apps/api/.env.example` khi phát triển cục bộ.

| Biến môi trường | Mặc định | Mô tả |
| --- | --- | --- |
| `BOOTSTRAP_ORG_NAME` | `Công ty Cổ phần Verune Việt Nam` | Tên doanh nghiệp tự động khởi tạo khi DB trống |
| `BOOTSTRAP_ORG_TAX_CODE` | `0109998888` | Mã số thuế doanh nghiệp (đối chiếu MST bên mua) |
| `BOOTSTRAP_ADMIN_EMAIL` | `admin@verune.vn` | Email Quản trị viên khởi tạo lần đầu |
| `BOOTSTRAP_ADMIN_PASSWORD` | `VeruneAdmin@2026` | Mật khẩu Quản trị viên ban đầu (đổi ngay trên production) |
| `DEMO_MODE` | `false` (`true` ở môi trường demo) | Khi `true`, seed thêm dữ liệu mẫu idempotent |
| `API_DATABASE_URL` | — | Chuỗi kết nối PostgreSQL 17 (chứa cả hàng đợi `FOR UPDATE SKIP LOCKED`) |
| `API_AGENT_SERVICE_URL` | `http://127.0.0.1:8090` | Địa chỉ dịch vụ Python FastAPI OCR & Fraud Shield |
| `API_AGENT_SERVICE_SECRET` / `AGENT_INTERNAL_SECRET` | — | Khóa xác thực nội bộ bắt buộc (fail-closed) giữa API và Agent |
| `AGENT_LLM_MODE` | `auto` | `auto` (Smart-Skip + failover LLM) hoặc `deterministic` (tắt LLM ngoài) |

## Trải nghiệm Sandbox `#demo`

Truy cập `/#demo` để trải nghiệm 2 tính năng song song:
1. **Phòng Lab Quét Tài Liệu Interactive Scan Viewer (`52% / 48%`)**: Kéo thả hóa đơn XML/PDF/ảnh thật hoặc chọn 1 trong 4 mẫu NĐ123 — di chuột vào bất kỳ trường nào để xem tia quét & **dây nối SVG Cubic Bezier 2 chiều** chỉ đúng vị trí trên chứng từ:
   - `SAMPLE_CLEAN_XML` — Hóa đơn XML NĐ123 có chữ ký số, khớp chuẩn 8/8 trường.
   - `SAMPLE_AMOUNT_MISMATCH_PDF` — Hóa đơn PDF lệch tổng tiền `+1.650.000đ` với khung tọa độ 8/8.
   - `SAMPLE_MISSING_SIG_XML` — Hóa đơn XML thiếu thẻ `<DSCKS>` & sai công thức VAT.
   - `SAMPLE_RISKY_MST_SCAN` — Ảnh scan PNG mang MST sai mod-11 & thuộc Watchlist (`0312345679`).
2. **Tạo tài khoản Sandbox 1 chạm**: Khởi tạo tức thì tổ chức cô lập kèm 3 vai trò (Admin / Kế toán / NCC), 2 nhà cung cấp, 1 MST Watchlist và **6 hồ sơ mẫu đủ trạng thái** (`EXP-2026-1001..1006`, bao gồm PDF có tọa độ Bounding Box sẵn tại `EXP-2026-1003` và XML có chữ ký số tại `EXP-2026-1001`).

## Quy trình CI/CD trên nhánh `main`

- Mọi thay đổi phát triển & kiểm thử trên `develop` trước, sau đó merge `--no-ff` vào `main`.
- Workflow `.github/workflows/ci-cd.yml` tự động thực thi:
  1. `node-ci`: Lint, kiểm tra ranh giới kiến trúc (Web 131 files + API 69 files), Build, Tooling tests (13/13), Security Audit (0 high/critical), Web Vitest (82/82), PG17 migration `0001→0006` và API unit/integration tests.
  2. `python-ci`: Cài Tesseract (`vie+eng`), chạy toàn bộ `pytest` và cổng chất lượng **`python -m app.reconciliation.benchmark --strict`** (`Field Accuracy ≥ 95%`, `BBox Coverage ≥ 90%`, `Fraud F1 = 100%`, `p95 < 2.500ms`).
  3. `deploy`: Deploy song song `agent-service` + `api` lên Railway (tự chạy migration `0006`), đợi `/health/ready`, deploy Frontend lên Vercel Production và chạy smoke test.

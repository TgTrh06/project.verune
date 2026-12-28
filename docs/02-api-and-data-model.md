# 02. Đặc tả API & Mô hình dữ liệu (14 bảng PostgreSQL 17)

Tài liệu tương tác OpenAPI 3.1.0 luôn sẵn sàng tại `/api/docs` (và JSON tại `/api/docs/openapi.json`).

## Danh mục Endpoint chính (`/api/v1`)

### Xác thực, Bảo mật OTP, Doanh nghiệp & Quản trị thành viên
- `GET /auth/session` — Đọc trạng thái phiên hiện tại và cấp `csrfToken`.
- `POST /auth/login` / `POST /auth/logout` — Đăng nhập/đăng xuất với HttpOnly cookie `VERUNE_SESSION` + bảo vệ CSRF.
- `POST /auth/forgot-password`, `POST /auth/verify-reset-code`, `POST /auth/reset-password` — Quy trình quên mật khẩu bằng **OTP 6 số** (anti-enumeration, khóa sau 5 lần sai, thu hồi toàn bộ phiên cũ).
- `POST /auth/change-password` — Tự đổi mật khẩu tài khoản hiện tại.
- `GET /organization`, `PATCH /organization` — Đọc/cập nhật tên pháp lý, MST doanh nghiệp và **Chính sách phê duyệt & SoD** (Admin).
- `GET /admin/users`, `POST /admin/users`, `PATCH /admin/users/:id`, `PATCH /admin/users/:id/role`, `POST /admin/users/:id/reset-password` — Quản lý thành viên và phân quyền (`admin`, `accountant`, `vendor`).

### Chi phí, Hóa đơn OCR, Scan Viewer & Báo cáo AP
- `GET /expenses/dashboard` — Tổng hợp chỉ số AP bên mua, tiến độ giải ngân/chứng từ, công nợ theo NCC và danh sách cần xử lý.
- `GET /expenses/sidebar-counts` — Số đếm badge thời gian thực cho Sidebar.
- `GET /expenses/fraud-alerts` — Tổng hợp cảnh báo từ Fraud Shield 5 luật.
- `GET /expenses/reports/summary`, `GET /expenses/reports/export?format=xlsx|vat_csv|vendor_csv|misa_csv` — Bảng kê GTGT khấu trừ TT80, tuổi nợ AP Aging, dự báo dòng tiền và xuất Excel MISA Pure-Node.
- `GET /expenses/vendor/portal`, `GET /expenses/vendor/statements/export` — Cổng đối tác & xuất bảng kê đối soát cho NCC.
- `POST /expenses/parse-draft`, `POST /expenses/:id/invoices/precheck` — Trích xuất nhanh điền biểu mẫu & kiểm tra trước (dry-run).
- `GET /expenses`, `POST /expenses`, `GET /expenses/:id`, `PATCH /expenses/:id` — Quản lý vòng đời khoản chi.
- `POST /expenses/:id/invoices/upload` — Nộp hóa đơn theo phiên bản `v1→v2` qua multipart API (magic-byte check + SHA-256).
- `GET /expenses/:id/invoices/:invoiceId/file` — Tải chứng từ gốc với MIME an toàn.
- `PATCH /expenses/:id/invoices/:invoiceId/fields` — Chỉnh sửa 8 trường trích xuất (lưu `override_history`) và đối chiếu lại ngay.
- `POST /expenses/:id/jobs/:jobId/retry` — Thử lại tác vụ trích xuất lỗi.
- `POST /expenses/:id/propose`, `POST /expenses/:id/request-reupload`, `POST /expenses/:id/decision`, `POST /expenses/:id/reopen`, `POST /expenses/:id/cancel` — Đề xuất, yêu cầu nộp lại, phê duyệt/từ chối (kiểm soát SoD), mở lại và hủy.
- `POST /expenses/batch-propose`, `POST /expenses/batch-approve` — Xử lý hàng loạt.
- `GET /expenses/:id/comments`, `POST /expenses/:id/comments` — Trao đổi giải trình hai chiều.

### Nhà cung cấp, Watchlist, Kiểm toán SHA-256, Thông báo & AI Monitor
- `GET /vendors`, `POST /vendors`, `PATCH /vendors/:id` — Danh mục nhà cung cấp.
- `GET /watchlist`, `POST /watchlist`, `DELETE /watchlist/:id` — Quản lý MST Watchlist cho Fraud Shield.
- `GET /audit-events`, `POST /audit-events/verify`, `GET /audit-events/export?format=csv|json` — Tra cứu phân trang, xác minh chuỗi băm SHA-256 và xuất dữ liệu kiểm toán.
- `GET /notifications`, `GET /notifications/stream`, `PATCH /notifications/:id/read`, `POST /notifications/read-all` — Thông báo thời gian thực SSE.
- `GET /admin/agent/monitor` — **(Admin · Chỉ đọc)** Giám sát sức khỏe Tesseract, Circuit Breakers `120s`, Smart Skip %, Cache Hit %, độ trễ `p50/p95`, độ chính xác lần đầu từ PostgreSQL, tần suất sửa tay 8 trường và `30` trace gần nhất.
- `POST /admin/agent/benchmark` — **(Admin)** Chạy bộ **Benchmark 12 ca hóa đơn Việt Nam** trực tiếp trên Python AI Agent.

### Demo Sandbox (Công khai)
- `GET /demo/config`, `POST /demo/sandbox` — Khởi tạo tổ chức Sandbox cô lập (giới hạn tần suất theo IP) kèm 3 vai trò, 2 NCC, 1 Watchlist MST và **6 hồ sơ chi phí mẫu**.
- `GET /demo/samples`, `GET /demo/samples/:sampleId/download`, `POST /demo/samples/:sampleId/evaluate`, `POST /demo/evaluate-upload` — Chạy thử OCR + Bounding Box + Fraud Shield trên 4 mẫu NĐ123 hoặc tệp kéo thả tạm thời trong bộ nhớ.

## Mô hình cơ sở dữ liệu (PostgreSQL 17 — 14 bảng cốt lõi, migration `0001→0006`)

1. `organizations` — Hồ sơ doanh nghiệp (`name`, `tax_code`, `approval_policy` JSONB, `status`).
2. `users` — Thành viên nội bộ & tài khoản NCC (`role`, `vendor_id`, `status`).
3. `sessions` — Phiên đăng nhập lưu hash SHA-256 token & CSRF token.
4. `password_reset_codes` — Mã OTP 6 số đặt lại mật khẩu (băm, đếm số lần thử, khóa 5 lần sai).
5. `user_preferences` — Tùy chọn giao diện sáng/tối, bảng màu, ngôn ngữ VI/EN và ngưỡng tin cậy OCR cá nhân.
6. `vendors` — Danh mục nhà cung cấp và MST đối chiếu.
7. `mst_watchlist` — Danh sách MST rủi ro cho Fraud Shield.
8. `expenses` — Khoản chi phí, số tiền dự kiến, hạn thanh toán, trạng thái duyệt & thông tin SoD/mở lại/hủy.
9. `expense_invoices` — Phiên bản hóa đơn, 8 trường trích xuất/chỉnh sửa, `line_items`, `bounding_boxes` (migration `0006`), `field_confidences`, `override_history`, `signature_details`, kết quả đối chiếu & Fraud Shield.
10. `extraction_jobs` — Hàng đợi bền bỉ `FOR UPDATE SKIP LOCKED` (`locked_until`, `locked_by`, `attempts`, `max_attempts`).
11. `expense_comments` — Chuỗi bình luận giải trình giữa NCC, Kế toán và Quản trị viên.
12. `organization_counters` — Bộ đếm mã hồ sơ tuần tự an toàn đồng thời theo từng tổ chức (`EXP-2026-xxxx`).
13. `notifications` — Thông báo in-app ưu tiên & trạng thái gửi email.
14. `audit_events` — Sổ nhật ký bất biến nối chuỗi `prev_hash → event_hash` bằng SHA-256.

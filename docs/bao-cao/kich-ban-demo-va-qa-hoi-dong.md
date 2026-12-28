# Kịch bản Demo Live (7–10 phút) & Bộ Q&A Phản biện Hội đồng — Verune

> **Tên đề tài:** *Xây dựng nền tảng đối chiếu hóa đơn điện tử đầu vào và phát hiện gian lận thanh toán B2B tích hợp trí tuệ nhân tạo*
> **Môi trường Demo Live:** https://pyneath.vercel.app · **OpenAPI 3.1:** https://api-production-f39495da.up.railway.app/api/docs

---

## PHẦN 1 — KỊCH BẢN DEMO LIVE 4 MÀN (7–10 PHÚT)

### Màn 1 — Phòng Lab Quét Tài Liệu Interactive Scan Viewer (`#demo` · ~2 phút)
- **URL:** `https://pyneath.vercel.app/#demo`
- **Thao tác:**
  1. Chọn mẫu **PDF lệch tổng tiền (`SAMPLE_AMOUNT_MISMATCH_PDF`)**.
  2. Chỉ cho hội đồng thấy hiệu ứng **tia quét laser Vero Aqua `1,2s`**, tốc độ bóc tách `pdfplumber_vector` (~46ms nội bộ / ~200ms qua mạng) và **8 khung tọa độ Bounding Box**.
  3. Di chuột lên thẻ **Tổng thanh toán (`18.150.000 ₫`)** → **dây nối SVG Cubic Bezier màu đỏ** tự động nối thẳng vào đúng số `18,150,000 VND` trên bản PDF và làm mờ 7 khung còn lại.
  4. (Tùy chọn) Chọn mẫu **Ảnh scan PNG rủi ro (`SAMPLE_RISKY_MST_SCAN`)** để chứng minh OCR Tesseract thật bắt cả **2 cảnh báo gian lận**: `MST_CHECKSUM_INVALID` + `MST_WATCHLIST_HIT`.
- **Câu chốt:** *"Thay vì trả về một hộp đen JSON, Verune biến kết quả AI thành bằng chứng trực quan để kế toán xác minh nguồn gốc từng con số trong 1 giây."*

### Màn 2 — Quy trình 3 vai trò Doanh nghiệp (Admin / Kế toán / Nhà cung cấp · ~3 phút)
- **Thao tác:**
  1. Bấm **Tạo tài khoản Demo 1 chạm** → hệ thống sinh tổ chức Sandbox cô lập kèm 3 tài khoản và **6 hồ sơ mẫu (`EXP-2026-1001..1006`)**.
  2. Đăng nhập **Admin** → mở **Tổng quan (`#overview`)**: nhấn mạnh góc nhìn **bên mua (Accounts Payable)**: tổng phải trả, thuế GTGT khấu trừ dự kiến, tiến độ giải ngân và công nợ theo từng NCC.
  3. Mở **`EXP-2026-1003` (PDF lệch `+550.000đ`)**: hover/focus ô input **Tổng tiền thanh toán** → dây nối Bezier **ghim cố định** khi kế toán đang sửa số; lưu sửa đổi sẽ lưu `override_history` và đối chiếu lại ngay.
  4. Mở **`EXP-2026-1001` (XML NĐ123)**: cho xem chế độ hiển thị chuẩn NĐ123 có thẻ chữ ký số XMLDSig `<DSCKS>`, hover dòng **Tổng thanh toán** vẫn nối dây Bezier mượt sang chứng từ XML!
  5. Mở **Trung tâm Fraud Shield (`#fraud-center`)**: xem hồ sơ **`EXP-2026-1004`** bị gắn `MST_WATCHLIST_HIT` (CRITICAL) và `MISSING_DIGITAL_SIGNATURE` (HIGH).
- **Phương án dự phòng:** Nếu mạng hội trường chập chờn khi tạo Sandbox, đăng nhập lại bằng tài khoản Sandbox đã tạo sẵn trước giờ bảo vệ.

### Màn 3 — Báo cáo Thuế TT80, Xuất Excel MISA & Kiểm chứng SHA-256 (`#reports`, `#audit` · ~2 phút)
- **Thao tác:**
  1. Mở **Báo cáo & Bảng kê GTGT (`#reports`)**: trình bày phân loại thuế khấu trừ TT80 (`Đủ điều kiện / Chờ duyệt / Không đủ điều kiện`), tuổi nợ **AP Aging** và dự báo dòng tiền.
  2. Bấm **Xuất Excel (`.xlsx`)** → mở nhanh tệp 3 sheet được sinh **Pure-Node OOXML (0 CVE)**.
  3. Mở **Nhật ký kiểm toán (`#audit`)** → bấm **Xác minh toàn vẹn chuỗi băm SHA-256** → hiện kết quả hợp lệ kèm mã `headHash`.

### Màn 4 — Giám sát AI Monitor Chỉ đọc & Chạy Benchmark 12 ca trực tiếp (`#settings/monitor` · ~2 phút)
- **Thao tác:**
  1. Vào **Cài đặt → Giám sát AI & Benchmark (`#settings/monitor`)**.
  2. Trình bày trạng thái **Tesseract `vie+eng`**, **Circuit Breakers `120s`**, **Smart Skip Rate**, **Cache Hit Rate**, **First-Pass Zero-Override Accuracy** và biểu đồ tần suất sửa tay 8 trường từ PostgreSQL thật.
  3. Bấm **Chạy Benchmark 12 ca** ngay trước Hội đồng (~3–5 giây) → hiển thị kết quả thật: **Field Accuracy `98,96%` (cổng ≥ 95%)**, **BBox Coverage `98,21%` (cổng ≥ 90%)**, **Fraud F1 `100,0%` (cổng = 100%)**, **p95 `1.705ms` (cổng < 2.500ms)**.
- **Câu chốt:** *"Mọi con số trên báo cáo đều được đo trực tiếp từ hạ tầng Production và khóa chặt bởi CI Quality Gate mỗi khi triển khai."*

---

## PHẦN 2 — BỘ 20 CÂU HỎI PHẢN BIỆN HỘI ĐỒNG & ĐÁP ÁN CHUẨN

### A. Nhóm AI, OCR & Benchmark
1. **Tại sao không gửi thẳng toàn bộ hóa đơn cho GPT-4o / Vision-LLM thay vì xây pipeline lai phức tạp?**
   - Hóa đơn điện tử Việt Nam có tỷ lệ lớn là XML NĐ123 và PDF vector — dùng parser xác định (`lxml`, `pdfplumber`) cho độ chính xác tuyệt đối 100%, độ trễ **1,7–49ms**, chi phí **0đ** và không bao giờ ảo giác (hallucination). Vision-LLM chỉ được kích hoạt khi thiếu trường hoặc độ tin cậy `< 0,85` (**Smart Skip**).
2. **Làm sao ngăn LLM sửa sai các trường mà regex đã đọc đúng?**
   - Áp dụng **khóa bảo vệ regex (`REGEX_LOCK_CONFIDENCE = 0,90`)** và **targeted repair prompt**: chỉ gửi các trường thiếu/mờ cho LLM, không ghi đè trường regex đạt `≥ 0,90`, sau đó hậu kiểm định dạng ISO date, số nguyên VND và chuẩn mod-11 MST.
3. **Tại sao trong Benchmark 12 ca có 1 ca `BM10` đạt 7/8 trường (`98,96%`) thay vì 12/12 tuyệt đối?**
   - Đó là **kết quả thực nghiệm trung thực trên Ubuntu Tesseract `vie+eng` thật**: ở `BM10_SCAN_PNG_RISKY_MST`, Tesseract vẫn phát hiện **100% cả 2 cảnh báo gian lận (`MST_CHECKSUM_INVALID` + `MST_WATCHLIST_HIT`, F1 = 1.0)** và đọc đúng 7/8 trường, chỉ sót `invoiceNumber` do đặc thù kerning font ảnh scan tổng hợp — minh họa rõ lý do cần cơ chế **Smart-Skip VLM dự phòng** và **màn hình hậu kiểm dây nối Bezier** cho kế toán.
4. **Hóa đơn ảnh mờ/chụp điện thoại kích thước nhỏ xử lý thế nào?**
   - Tiền xử lý tự động: chặn ảnh bom `> 40 MP`, phóng to ảnh `< 1200px` bằng `LANCZOS`, xoay theo EXIF, chuyển xám + `autocontrast(cutoff=1)` + `UnsharpMask(1.2, 135%, 3)`, chạy Tesseract `--oem 3 --psm 6` và tự dự phòng `--psm 4` khi thiếu `≥ 3` trường.
5. **Nếu nhà cung cấp LLM bên ngoài bị treo hoặc hết hạn mức API thì hệ thống có bị sập theo không?**
   - Không. `ReconciliationLlmClient` có **failover 3 tầng** (`Beeknoee → OpenRouter → OpenAI → Deterministic`), ngân sách `6s/request` & `9s` tổng, kết nối pooling `httpx.Client` và **Circuit Breaker `120s`** (tự ngắt provider sau 2 lỗi liên tiếp để tránh kéo chậm toàn bộ hàng đợi).
6. **Làm sao suy luận thuế GTGT an toàn mà không bịa số liệu?**
   - Chỉ suy luận khi chênh lệch `Tổng - Tiền hàng` khớp đúng thuế suất hợp pháp Việt Nam (`0%`, `5%`, `8%`, `10%`) trong sai số `±2đ` hoặc khớp tổng `lineItems`. Trường suy luận bị gắn độ tin cậy **`0,78` (nhãn hổ phách `< 0,85`)** buộc kế toán nhìn thấy và xác nhận.
7. **Tọa độ Bounding Box cho ngày dài tiếng Việt và MST có khoảng trắng được gắn như thế nào?**
   - Bộ **Multi-token Union Bounding Box Merger** gom các từ theo dòng ngang (`y_tol = 0.65 * median_h`), khớp cả cụm liên tiếp (`"Ngày 20 tháng 12 năm 2026"`, `"031 245 6782"`) thành 1 khung hợp nhất và dùng điểm nhãn lân cận (**Line-label Disambiguation**) để tách đúng khi VAT `0%` làm trùng giá trị `Tiền hàng == Tổng tiền`.
8. **Tại sao tab Giám sát AI (`#settings/monitor`) là chỉ đọc (read-only), không cho Admin chỉnh ngưỡng Circuit Breaker hoặc prompt ngay trên UI?**
   - Để tránh lệch cấu hình giữa giao diện và mã nguồn khi triển khai lại (configuration drift), giữ tính tái lập cho bộ kiểm định CI/CD. Tham số nhạy cảm được quản lý tập trung qua code & biến môi trường Railway; UI tập trung quan sát và kiểm định định lượng.

### B. Nhóm Gian lận (Fraud Shield), Nghiệp vụ Kế toán & Pháp lý VN
9. **Fraud Shield 5 luật xử lý hóa đơn có chiết khấu thương mại và phí dịch vụ như thế nào để tránh báo động giả?**
   - Parser bóc riêng `<TTCKTMai>` (`discountVnd`) và `<TPhi>` (`feeVnd`); luật `VAT_FORMULA_MISMATCH` kiểm tra công thức chuẩn `Tiền hàng - Chiết khấu + Phí + Thuế GTGT = Tổng thanh toán` (dung sai `±2đ`) trước khi kết luận sai lệch.
10. **Kẻ gian cố tình nộp lại hóa đơn `00000102` dưới dạng `102` để lách trùng lặp thì hệ thống có bắt được không?**
    - Có. `expense_matcher.py` và fallback API đều chuẩn hóa `MST|SERIES|NUMBER` (viết hoa ký hiệu, **cắt số 0 đầu** cho số hóa đơn thuần số → `102 == 00000102`) kết hợp kiểm tra mã băm nội dung **SHA-256**.
11. **Thuật toán kiểm tra MST Việt Nam hoạt động theo căn cứ nào?**
    - Theo **Thông tư 105/2020/TT-BTC** (thuật toán mod-11 với trọng số `[31, 29, 23, 19, 17, 13, 7, 5, 3]`), kiểm tra chữ số thứ 10 và từ chối hậu tố chi nhánh không hợp lệ (`-000`).
12. **Dung sai đối chiếu số tiền được tính như thế nào?**
    - Áp dụng ngưỡng chặt **`MIN(expected * tolerancePct%, toleranceVnd)`** (mặc định `MIN(2%, 50.000đ)`) để hóa đơn giá trị lớn hàng tỷ đồng không bị lọt sai lệch hàng chục triệu đồng.
13. **Hệ thống hỗ trợ gì cho công tác kế toán thuế thực tế tại Việt Nam?**
    - Phân loại khấu trừ **Bảng kê GTGT đầu vào TT80** (`deductible`/`pending`/`ineligible`), báo cáo **Tuổi nợ AP Aging**, **Dự báo dòng tiền phải trả**, và xuất trực tiếp **Excel `.xlsx` 3 sheet** + **CSV định khoản MISA** (`TK 642/1331/331`).
14. **Phân tách nhiệm vụ (Separation of Duties — SoD) được đảm bảo ra sao?**
    - Admin có thể bật `enforceSeparationOfDuties` trong Cài đặt → hệ thống chặn ở tầng backend (`HTTP 403`) không cho người đã gửi đề xuất phê duyệt tự duyệt chính khoản chi đó; đồng thời mọi quyết định duyệt ngoại lệ hoặc từ chối bắt buộc có lý do tối thiểu 3 ký tự.

### C. Nhóm Kiến trúc, Cơ sở dữ liệu & Bảo mật
15. **Tại sao dùng hàng đợi PostgreSQL `FOR UPDATE SKIP LOCKED` thay vì message broker ngoài?**
    - Giảm điểm lỗi đơn (SPOF) và chi phí vận hành hạ tầng (không tốn chi phí polling TLS liên tục sang dịch vụ hàng đợi ngoài), đảm bảo tính bền vững giao dịch ACID chung với bảng `expense_invoices`, tự động cấp phát khóa thuê `90s` và thu hồi job mồ côi khi API restart.
16. **Tại sao không upload file trực tiếp từ trình duyệt lên S3 qua Presigned PUT?**
    - Tránh lỗi **CORS** và rò rỉ chính sách bucket S3 của bên thứ ba; đi qua endpoint multipart xác thực giúp API kiểm tra **magic bytes** chống giả mạo đuôi file, kiểm soát dung lượng `25 MB` và tính SHA-256 chuẩn phía máy chủ.
17. **Chuỗi kiểm toán SHA-256 hoạt động thế nào và chống sửa trực tiếp trong DB ra sao?**
    - Mỗi bản ghi `audit_events` đánh số tuần tự `seq` theo tổ chức và tính `event_hash = SHA256(seq | prev_hash | action | actor | payload | timestamp)`. Bất kỳ thao tác sửa/xóa 1 dòng nào trực tiếp trong PostgreSQL sẽ làm gãy chuỗi khi chạy `POST /audit-events/verify`.
18. **Chống tấn công bảo mật phổ biến (XXE, CSRF, XSS, Enumeration) như thế nào?**
    - XML parser tắt `resolve_entities`, `no_network=True`, chặn `<!DOCTYPE>/<!ENTITY>`; API dùng **HttpOnly cookie + CSRF token + origin check**; quy trình quên mật khẩu OTP 6 số trả thông báo đồng nhất (anti-enumeration) và khóa sau 5 lần sai; **0 lỗ hổng high/critical** trong `pnpm audit:security`.
19. **Hiệu năng giao diện Frontend được tối ưu ra sao để không giật lag?**
    - Gói khởi đầu `#login` chỉ **`59,72 kB` gzip** (`pdfjs-dist` tải động), cố định singleton i18n tránh render loop, **SWR View Cache (`25s`)**, hủy request cũ bằng `AbortController`, toàn bộ animation/scan sweep dùng `transform`/`opacity` GPU (`prefers-reduced-motion`-safe) và dây nối Bezier cập nhật qua `requestAnimationFrame`.
20. **Hướng phát triển thực tiễn tiếp theo sau đồ án là gì?**
    - Tích hợp **đối chiếu 3 chiều PO – GRN – Hóa đơn** với hệ thống ERP (SAP/Odoo/MISA AMIS qua webhook), xác thực **chữ ký số mật mã đầy đủ (OCSP/CRL chứng thư CA Việt Nam)** thay vì kiểm tra cấu trúc thẻ `<DSCKS>`, và mở rộng tập dữ liệu Benchmark hóa đơn scan thực tế từ nhiều nhà phát hành (VNPT, Viettel, BKAV, MISA) để fine-tune mô hình OCR tiếng Việt.

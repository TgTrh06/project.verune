# Kịch bản Demo Live (7–10 phút) & Bộ Q&A Phản biện Hội đồng — Verune

> **Tên đề tài chính thức:** *Nghiên cứu và xây dựng công cụ quản lý hóa đơn điện tử đầu vào tích hợp AI hỗ trợ đối chiếu và cảnh báo bất thường*  
> **SVTH:** Trịnh Thanh Tùng (`MSV: 22810310321 · Lớp: D17CNPM5 · Khóa: 2022 - 2027`) · **GVHD:** TS. Nguyễn Thị Hồng Khánh  
> **Môi trường Demo Live:** https://pyneath.vercel.app · **OpenAPI 3.1:** https://api-production-f39495da.up.railway.app/api/docs · **Prometheus:** `/metrics`  
> **Chỉ số mới nhất (CI `52565973127` · `2ff64da` · 29/12/2026):** **`98,0/100` (Hạng A+ · 0 P0–P3)** · Benchmark **`12/12` (`100%` FieldAcc · `100%` BBoxCov · `FraudF1 = 1,00` · `p50 = 13,8ms` · `p95 = 450,7ms`)** · Pytest **`42/42`** · API PG17 **`60/60`** · Web Vitest **`87/87`** · Lighthouse **`99/100/100/100` (Desktop) / `92/100/100/100` (Mobile)** · Axe **`0/28`**  
> **Bộ slide đồng bộ (12 slide Concept "EPU Prestige × Verune" · Tháng 01/2027):** `docs/bao-cao/Slide-Bao-ve-DATN-Verune-EPU.pptx` & `docs/bao-cao/slide-verune-epu.html`

---

## PHẦN 0 — LỘ TRÌNH 12 SLIDE BẢO VỆ (`.pptx` & `.html` · 10 PHÚT)

| Slide | Tiêu đề | Thời lượng | Điểm nhấn trình bày |
| :--- | :--- | :---: | :--- |
| **S01** | Trang bìa — `VERUNE` | 0:25 | Giới thiệu đề tài, SVTH (`22810310321`), GVHD & URL Live |
| **S02** | Mục lục (4 chương chuẩn mẫu EPU) | 0:20 | Khung xanh `#061395` + 4 dải mục kem-đào đánh số |
| **S03** | Ch.1 · 4 nút thắt hóa đơn đầu vào (AP) & giải pháp | 0:45 | Ánh xạ 1-1 pain point ↔ chỉ số đo Production |
| **S04** | Ch.1 · Kiến trúc 4 tầng C4 | 0:45 | React 19 · NestJS 11 · PG17 `SKIP LOCKED` · Python FastAPI |
| **S05** | Ch.2 · 14 Use Case & Vòng đời 9 trạng thái | 0:50 | 3 phân hệ (`UC01–UC14`), RBAC & kiểm soát SoD |
| **S06** | Ch.2 · 3 Biểu đồ lớp & CSDL 4 lớp | 0:50 | 3 UML Class + 14 bảng Crow's Foot FK + 8 `JSONB` (`0001→0006`) |
| **S07** | Ch.3 · AI lai 3 tầng, Deskew & NĐ123 View | 1:00 | XML `lxml` → PDF `pdfplumber` → Tesseract `vie+eng` (280 DPI, Deskew, Làm phẳng nền) + Bản tái lập NĐ123 |
| **S08** | Ch.3 · Smart-Skip & Beeknoee 2 tầng | 0:45 | Cổng `≥ 0,85`, `bee-tok/gemini-3.5-flash` → `bee/gemini-4-hydrogen`, Circuit Breaker `120s` |
| **S09** | Ch.3 · Fraud Shield 5 luật & SHA-256 | 0:45 | Mod-11, Watchlist, trùng hóa đơn (`F1 = 1,00`) & `verify()` |
| **S10** | Ch.3 & 4 · Benchmark 12 ca & CI/CD `main` | 0:55 | `12/12 (100%)` · `p50 = 13,8ms` · `p95 = 450,7ms` · Prometheus/Grafana · **`98,0/100` (A+)** |
| **S11** | Live Demo 4 màn & Mã QR Mobile | 0:30 | Mời Hội đồng quét QR `pyneath.vercel.app/#demo` trên điện thoại |
| **S12** | Kết luận, Hướng phát triển & Q&A | 0:30 | Tổng kết đóng góp, hướng GDT/ERP/VLM & cảm ơn Hội đồng |

---

## PHẦN 1 — KỊCH BẢN DEMO LIVE 4 MÀN (7–10 PHÚT)

> **Nhãn điều hướng Sidebar tinh gọn mới nhất:**
> - **Admin / Kế toán:** `Tổng quan` · `Hóa đơn` · `Rà soát` · `Fraud Shield` · `Báo cáo GTGT` · `Nhà cung cấp` · `Kiểm toán` · `Thành viên`
> - **Nhà cung cấp (Đối tác):** `Tổng quan` · `Khoản chi` · `Nộp hóa đơn` · `Đối soát`
> - **Dùng chung:** `Thông báo` · `Hướng dẫn` · `Cài đặt`

### Màn 1 — Phòng Lab Quét Tài Liệu Interactive Scan Viewer (`#demo` · ~2 phút)
- **URL:** `https://pyneath.vercel.app/#demo`
- **Thao tác:**
  1. Chọn mẫu **PDF lệch tổng tiền (`SAMPLE_AMOUNT_MISMATCH_PDF`)**.
  2. Chỉ cho hội đồng thấy hiệu ứng **tia quét laser Vero Aqua `1,2s`**, tốc độ bóc tách `pdfplumber_vector` (~46ms nội bộ / ~200ms qua mạng) và **8 khung tọa độ Bounding Box**.
  3. Di chuột lên thẻ **Tổng thanh toán (`18.150.000 ₫`)** → **dây nối SVG Cubic Bezier màu đỏ** tự động nối thẳng vào đúng số `18,150,000 VND` trên bản PDF và làm mờ 7 khung còn lại.
  4. (Khuyến nghị) Kéo thả **PDF scan xấu nhăn/nghiêng (`smoke-degraded-crease-tilt.pdf`)** hoặc bấm **Quét sâu AI** → trình diễn pipeline thực tế trên Railway (`HTTP 200`, `20,1s`, tự động `AUTO_DESKEWED_-3.5°` + `ILLUMINATION_FLATTENED`, `8/8` trường, `8/8` BBox duy nhất, confidence hiệu chỉnh `0,90`, `1.854` Beeknoee tokens).
  5. Bấm tab **`Bản tái lập NĐ123`** để chuyển đổi 1 chạm **`Bản gốc ↔ Bản tái lập chuẩn NĐ123`** (hiển thị lại chuẩn hóa kèm watermark `BẢN TÁI LẬP ĐỐI CHIẾU — KHÔNG THAY THẾ HÓA ĐƠN GỐC` & nút In A4).
  6. (Tùy chọn) Chọn mẫu **Ảnh scan PNG rủi ro (`SAMPLE_RISKY_MST_SCAN`)** để chứng minh OCR Tesseract thật bắt cả **2 cảnh báo bất thường**: `MST_CHECKSUM_INVALID` + `MST_WATCHLIST_HIT`.
- **Câu chốt:** *"Thay vì trả về một hộp đen JSON, Verune biến kết quả AI — kể cả từ hóa đơn chụp nhăn/nghiêng — thành bằng chứng trực quan kèm bản tái lập chuẩn NĐ123 để kế toán xác minh từng con số trong 1 giây."*

### Màn 2 — Quy trình 3 vai trò Doanh nghiệp (Admin / Kế toán / Nhà cung cấp · ~3 phút)
- **Thao tác:**
  1. Bấm **Tạo tài khoản Demo 1 chạm** → hệ thống sinh tổ chức Sandbox cô lập kèm 3 tài khoản và **6 hồ sơ mẫu (`EXP-2026-1001..1006`)**.
  2. Đăng nhập **Admin** → mở **Tổng quan (`#overview`)**: nhấn mạnh góc nhìn **bên mua (Accounts Payable)**: tổng phải trả, thuế GTGT khấu trừ dự kiến, tiến độ giải ngân và công nợ theo từng NCC.
  3. Mở **`EXP-2026-1003` (PDF lệch `+550.000đ`)**: hover/focus ô input **Tổng tiền thanh toán** → dây nối Bezier **ghim cố định** khi kế toán đang sửa số; bấm chuyển **`Bản gốc ↔ Bản tái lập NĐ123`** để chứng minh mọi chỉnh sửa tay đều đồng bộ tức thời sang bản tái lập; lưu sửa đổi sẽ lưu `override_history` và đối chiếu lại ngay.
  4. Mở **`EXP-2026-1001` (XML NĐ123)**: cho xem chế độ hiển thị chuẩn NĐ123 có thẻ chữ ký số XMLDSig `<DSCKS>`, hover dòng **Tổng thanh toán** vẫn nối dây Bezier mượt sang chứng từ XML!
  5. Mở tab **Fraud Shield (`#fraud-center`)**: xem hồ sơ **`EXP-2026-1004`** bị gắn `MST_WATCHLIST_HIT` (CRITICAL) và `MISSING_DIGITAL_SIGNATURE` (HIGH).
  6. *(Tùy chọn)* Chuyển sang tài khoản **Nhà cung cấp (`Đối tác`)** để minh họa các tab tinh gọn `Khoản chi`, `Nộp hóa đơn`, `Đối soát` cô lập dữ liệu theo `vendorId`.
- **Phương án dự phòng:** Nếu mạng hội trường chập chờn khi tạo Sandbox, đăng nhập lại bằng tài khoản Sandbox đã tạo sẵn trước giờ bảo vệ.

### Màn 3 — Báo cáo Thuế TT80, Xuất Excel MISA & Kiểm chứng SHA-256 (`#reports`, `#audit` · ~2 phút)
- **Thao tác:**
  1. Mở tab **Báo cáo GTGT (`#reports`)**: trình bày phân loại thuế khấu trừ TT80 (`Đủ điều kiện / Chờ duyệt / Không đủ điều kiện`), tuổi nợ **AP Aging** và dự báo dòng tiền.
  2. Bấm **Xuất Excel (`.xlsx`)** → mở nhanh tệp 3 sheet được sinh **Pure-Node OOXML (0 CVE)**.
  3. Mở tab **Kiểm toán (`#audit`)** → bấm **Xác minh toàn vẹn chuỗi băm SHA-256** → hiện kết quả hợp lệ kèm mã `headHash`.

### Màn 4 — Giám sát AI Monitor Chỉ đọc & Chạy Benchmark 12 ca trực tiếp (`#settings/monitor` · ~2 phút)
- **Thao tác:**
  1. Vào **Cài đặt → Giám sát AI & Benchmark (`#settings/monitor`)**.
  2. Trình bày trạng thái **Tesseract `vie+eng`**, kiến trúc **Beeknoee Verify-and-Repair 2 tầng (`bee-tok/gemini-3.5-flash` → `bee/gemini-4-hydrogen`)**, **Token đã tiêu thụ & chi phí theo model**, **Circuit Breakers `120s`**, **Smart Skip Rate**, **Cache Hit Rate**, **Prometheus `/metrics` + Grafana (`infra/monitoring/`)** và biểu đồ tần suất sửa tay 8 trường từ PostgreSQL thật.
  3. Bấm **Chạy Benchmark 12 ca** ngay trước Hội đồng (~2–4 giây) → hiển thị kết quả thật: **12/12 ĐẠT · Field Accuracy `100,0%` (cổng ≥ 95%)**, **BBox Coverage `100,0%` (cổng ≥ 90%)**, **Fraud F1 `1,00` (cổng = 1,00)**, **p50 `13,8ms` · p95 `450,7ms` (cổng < 2.500ms)**.
- **Câu chốt:** *"Mọi con số trên báo cáo đều được đo trực tiếp từ hạ tầng Production và khóa chặt bởi CI Quality Gate mỗi khi triển khai."*

---

## PHẦN 2 — BỘ 25 CÂU HỎI PHẢN BIỆN HỘI ĐỒNG & ĐÁP ÁN CHUẨN

### A. Nhóm AI, OCR & Benchmark
1. **Tại sao không gửi thẳng toàn bộ hóa đơn cho GPT-4o / Vision-LLM thay vì xây pipeline lai phức tạp?**
   - Hóa đơn điện tử Việt Nam có tỷ lệ lớn là XML NĐ123 và PDF vector — dùng parser xác định (`lxml`, `pdfplumber`) cho độ chính xác tuyệt đối 100%, độ trễ **1,7–49ms**, chi phí **0đ** và không bao giờ ảo giác (hallucination). Vision-LLM chỉ được kích hoạt khi thiếu trường hoặc độ tin cậy `< 0,85` (**Smart Skip**).
2. **Làm sao ngăn LLM sửa sai các trường mà regex đã đọc đúng?**
   - Áp dụng **khóa bảo vệ regex (`REGEX_LOCK_CONFIDENCE = 0,90`)** và **targeted repair prompt**: chỉ gửi các trường thiếu/mờ cho LLM, không ghi đè trường regex đạt `≥ 0,90`, sau đó hậu kiểm định dạng ISO date, số nguyên VND và chuẩn mod-11 MST.
3. **Làm thế nào Verune đạt từ `11/12 (98,96%)` lên tuyệt đối `12/12 (100%)` trên Benchmark CI và xử lý tốt hóa đơn nhăn/nghiêng xấu?**
   - Ở phiên bản đầu, ca `BM10_SCAN_PNG_RISKY_MST` hụt `invoiceNumber='00000210'` (`7/8`, `1.936ms`). Sau khi bổ sung regex chịu nhiễu tiếng Việt, chiến lược OCR **primary-first**, tăng render PDF scan lên **`280 DPI`**, bổ sung **Auto-Deskew (`±0,5°–10°`)** & **Illumination Flattening** (làm phẳng nếp gấp/đổ bóng) cùng **Fuzzy Token BBox Recovery**, toàn bộ **12/12 ca đều đạt 8/8 trường (`100%`) và 56/56 BBox (`100%`)**, `p50` **`13,8ms`**, `p95` **`450,7ms`**. Kiểm thử live hóa đơn nhăn/nghiêng `smoke-degraded-crease-tilt.pdf` trên Production đạt `HTTP 200` trong `20,1s`, `8/8` trường, `8/8` BBox duy nhất, confidence hiệu chỉnh `0,90`.
4. **Hóa đơn ảnh mờ/chụp điện thoại nhăn, nghiêng xử lý thế nào?**
   - Tiền xử lý tự động bằng `NumPy + Pillow`: chặn ảnh bom `> 40 MP`, xoay theo EXIF, **Auto-Deskew ±0,5°–10°**, **Illumination Flattening** khử nếp gấp/bóng đổ, phóng to ảnh `< 1200px` bằng `LANCZOS`, xám hóa + `autocontrast` + `UnsharpMask`, render PDF scan `280 DPI`, chạy Tesseract `--oem 3 --psm 6` (fallback `--psm 4`). Khi thiếu/mờ trường sẽ cắt **focused crops (Header & Totals)** gửi VLM Beeknoee 2 tầng và khớp mờ lại tọa độ BBox.
5. **Nếu nhà cung cấp LLM bên ngoài bị treo hoặc hết hạn mức API thì hệ thống có bị sập theo không?**
   - Không. `ReconciliationLlmClient` áp dụng kiến trúc **Beeknoee Verify-and-Repair 2 tầng** (`bee-tok/gemini-3.5-flash` timeout `24s`, `max_tokens=2600` → `bee/gemini-4-hydrogen` timeout `28s`, `max_tokens=3000`, `reasoning_effort="low"`, NestJS timeout `75s/55s`), bảo vệ bằng **Circuit Breaker `120s`** (tự ngắt sau 2 lỗi liên tiếp) và fallback **Deterministic Regex/OCR**. Token tiêu thụ được ghi trực tiếp lên `#settings/monitor` và **Prometheus `/metrics`**.
6. **Làm sao suy luận thuế GTGT an toàn mà không bịa số liệu?**
   - Chỉ suy luận khi chênh lệch `Tổng - Tiền hàng` khớp đúng thuế suất hợp pháp Việt Nam (`0%`, `5%`, `8%`, `10%`) trong sai số `±2đ` hoặc khớp tổng `lineItems`. Trường suy luận bị gắn độ tin cậy **`0,78` (nhãn hổ phách `< 0,85`)** buộc kế toán nhìn thấy và xác nhận.
7. **Tọa độ Bounding Box cho ngày dài tiếng Việt và MST có khoảng trắng được gắn như thế nào?**
   - Bộ **Multi-token Union Bounding Box Merger** gom các từ theo dòng ngang (`y_tol = 0.65 * median_h`), khớp cả cụm liên tiếp (`"Ngày 20 tháng 12 năm 2026"`, `"031 245 6782"`) thành 1 khung hợp nhất và dùng điểm nhãn lân cận (**Line-label Disambiguation**) để tách đúng khi VAT `0%` làm trùng giá trị `Tiền hàng == Tổng tiền`.
8. **Tại sao tab Giám sát AI (`#settings/monitor`) là chỉ đọc (read-only), không cho Admin chỉnh ngưỡng Circuit Breaker hoặc prompt ngay trên UI?**
   - Để tránh lệch cấu hình giữa giao diện và mã nguồn khi triển khai lại (configuration drift), giữ tính tái lập cho bộ kiểm định CI/CD. Tham số nhạy cảm được quản lý tập trung qua code & biến môi trường Railway; UI tập trung quan sát và kiểm định định lượng.

### B. Nhóm Cảnh báo Bất thường (Fraud Shield), Nghiệp vụ Kế toán & Pháp lý VN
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
    - Gói khởi đầu `#login` chỉ **`60,21 kB` gzip** (`pdfjs-dist` tải động), cố định singleton i18n tránh render loop, **SWR View Cache (`25s`)**, hủy request cũ bằng `AbortController`, toàn bộ animation/scan sweep dùng `transform`/`opacity` GPU (`prefers-reduced-motion`-safe) và dây nối Bezier cập nhật qua `requestAnimationFrame`.
20. **Hướng phát triển thực tiễn tiếp theo sau đồ án là gì?**
    - Tích hợp **đối chiếu 3 chiều PO – GRN – Hóa đơn** với hệ thống ERP (SAP/Odoo/MISA AMIS qua webhook), xác thực **chữ ký số mật mã đầy đủ (OCSP/CRL chứng thư CA Việt Nam)** thay vì kiểm tra cấu trúc thẻ `<DSCKS>`, và mở rộng tập dữ liệu Benchmark hóa đơn scan thực tế từ nhiều nhà phát hành (VNPT, Viettel, BKAV, MISA) để fine-tune mô hình OCR tiếng Việt.

### D. Nhóm Phân tích thiết kế (14 UC, 3 Biểu đồ lớp, 4 lớp Schema) & Responsive Mobile
21. **Tại sao mở rộng từ 9 lên 14 Use Case phân 3 phân hệ (`UC01–UC14`)?**
    - Để phản ánh **đầy đủ 100% tính năng đang chạy thật** trên hệ thống thay vì bỏ sót các luồng quản trị & cộng tác quan trọng: Quản trị thành viên/RBAC & chính sách SoD (`UC10`), Nhà cung cấp & MST Watchlist (`UC11`), Cổng đối tác NCC nộp nhanh/đối soát (`UC12`), Trao đổi giải trình & thông báo SSE/Email (`UC13`), và Sandbox Demo 1 chạm / Lab OCR (`UC14`). Tách thành 3 sơ đồ phân hệ giúp mỗi biểu đồ thoáng, không chồng chéo đường liên kết.
22. **Kiến trúc Ports & Adapters thể hiện thế nào qua 3 Biểu đồ lớp UML 2.5?**
    - Mỗi phân hệ tách rõ tầng **Domain/Entity** (VD: Aggregate Root `Expense`, `AuditEvent` bất biến), **Application Service** (`IdentityService`, `PreferencesService`, `ExpensesService`, `DemoService`), **Domain Utilities thuần** (`AuditHashChain`, `MstValidator`, `XlsxExporter`) và **Ports/Interfaces** (`MailerPort`, `DocumentStoragePort`, `NotificationEventsPort`, `ExpenseAgentPort`), cùng phân hệ riêng cho **Python AI Agent**. Ranh giới phụ thuộc được kiểm tra tự động qua `check-boundaries.cjs` (`131` tệp Web + `69` tệp API, `0` cycle).
23. **Tại sao chọn mô hình lai 14 bảng quan hệ + 8 cột `JSONB` thay vì chuẩn hóa toàn phần (3NF) thành 25+ bảng?**
    - Các thực thể nghiệp vụ cốt lõi cần ràng buộc toàn vẹn chặt (`organizations`, `users`, `vendors`, `expenses`, `expense_invoices`, `extraction_jobs`, `audit_events`) được chuẩn hóa quan hệ 100% kèm khóa ngoại `RESTRICT/CASCADE/SET NULL`. Ngược lại, dữ liệu bán cấu trúc đi liền snapshot chứng từ như `bounding_boxes[]`, `line_items[]`, `override_history[]`, `fraud_findings[]`, `signature_details` và `approval_policy` lưu `JSONB` (xác thực chặt bởi Zod v4) giúp **loại bỏ hàng loạt phép JOIN tốn chi phí** khi mở Scan Viewer và bảo toàn snapshot bất biến tại thời điểm đối chiếu.
24. **Chuỗi Drizzle Migration `0001 → 0006` đảm bảo an toàn dữ liệu và idempotency trên Production ra sao?**
    - Toàn bộ migration đều viết theo nguyên tắc **idempotent** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` trước khi tạo lại CHECK constraint). Từ bản `0001` (nền tảng) → `0002` (sửa `currency`/`due_date`/cascade) → `0003` (tinh gọn Single-Enterprise, dọn 10 bảng cũ) → `0004` (`password_reset_codes`) → `0005` (`expense_comments`, `organization_counters`, `SKIP LOCKED`, `approval_policy`, index kép) → `0006` (`bounding_boxes jsonb DEFAULT '[]'`), hệ thống nâng cấp mượt mà mà không gây downtime hay mất dữ liệu.
25. **Giải pháp tối ưu Mobile (`360–430px`) & Tablet (`768px`) cho buổi bảo vệ QR trực tiếp của Hội đồng gồm những gì?**
    - Áp dụng đồng bộ 4 kỹ thuật: (1) `viewport-fit=cover` + `overflow-x: clip` + `text-base sm:text-sm` chống iOS Safari tự zoom input, (2) **Mobile Bottom Nav** phân vai trò có badge (Admin `5`, Kế toán `5`, NCC `4`) và Topbar gọn, (3) **Bảng dữ liệu Hybrid** (thẻ xếp dọc `md:hidden` cho danh sách nghiệp vụ, cột neo trái sticky + gợi ý vuốt ngang cho bảng kế toán TT80/Audit), (4) **`DocumentScanViewer` cảm ứng** (PDF Auto-Fit qua `ResizeObserver`, vùng chạm BBox `-inset-2`, Sticky Mobile Action Bar phía trên Bottom Nav). Đã kiểm định tự động **28/28 lượt quét Axe WCAG 2.1 AA (`0` vi phạm)**, **Lighthouse Mobile `92/100/100/100`**, và **WebKit iPhone 13 `200 OK` + SSE**.

---

## PHẦN 3 — 5 CÂU HỎI PHẢN BIỆN CHÍNH THỨC THEO RUBRIC ĐATN KHOA CNTT (EPU)

> *Bám sát trực tiếp bảng câu hỏi phản biện trong `1. Đồ án tốt nghiệp - Nội dung.docx` và `RUBRIC` chính thức của Trường Đại học Điện lực.*

1. **Phạm vi bài toán có phù hợp chưa?**
   - **Trả lời:** Rất phù hợp và sắc nét. Đề tài tập trung giải quyết trọn vẹn khâu **quản lý, đối chiếu hóa đơn điện tử đầu vào (AP) và cảnh báo bất thường** cho một doanh nghiệp bên mua theo đúng chuẩn pháp lý Việt Nam (NĐ123/2020, TT78/2021, TT80/2021, TT105/2020). Không dàn trải sang bài toán ERP toàn diện hay xuất hóa đơn đầu ra, phạm vi đủ sâu để hiện thực hóa hoàn chỉnh cả 4 tầng (Web, API, AI/OCR Agent, PostgreSQL 17) và triển khai Cloud thực tế.
2. **Phần triển khai thực hiện đã bao quát đủ phạm vi của bài toán chưa?**
   - **Trả lời:** Bao quát đầy đủ **14/14 Use Case (`UC01–UC14`)** chia 3 phân hệ rõ ràng: (1) Xác thực HttpOnly/CSRF, OTP 6 số, RBAC, SoD, NCC/Watchlist, Sandbox Demo 1 chạm; (2) Vòng đời khoản chi 9 trạng thái, upload v1/v2 kiểm tra magic-byte, hàng đợi `SKIP LOCKED`, cổng đối tác NCC nộp nhanh, thông báo SSE/Email; (3) Pipeline AI lai 3 tầng, dây nối SVG Bezier hai chiều, Fraud Shield 5 luật luôn bật, báo cáo GTGT TT80/Excel OOXML, chuỗi băm kiểm toán SHA-256 và Admin AI Monitor.
3. **Kết quả thực nghiệm và đánh giá có đảm bảo độ tin cậy không?**
   - **Trả lời:** Hoàn toàn tái lập được và khóa chặt bởi CI/CD tự động trên `main` (`CI Run 52565973127`, `29/12/2026`). Mọi chỉ số đều đo thật qua **3 vòng kiểm thử Stage 1–3 (`77,5 → 93,0 → 98,0/100 · Hạng A+`)**: Benchmark **12/12 (`100%` FieldAcc, `100%` BBoxCov, `FraudF1=1,00`, `p50=13,8ms`, `p95=450,7ms`)**, Pytest **`42/42`**, API PG17 **`60/60`**, Web Vitest **`87/87`**, **0/28** vi phạm Axe WCAG 2.1 AA, Lighthouse Desktop **`99/100/100/100`** / Mobile **`92/100/100/100`**, kiểm thử live hóa đơn nhăn/nghiêng `smoke-degraded-crease-tilt.pdf` đạt **`8/8` trường & `8/8` BBox** (`20,1s`, `1.854` Beeknoee tokens), và tích hợp giám sát **Prometheus `/metrics` + Grafana**. Các giới hạn (ảnh mờ cực đoan `edge2`, chữ ký số mức cấu trúc thẻ) đều được công bố trung thực.
4. **Tính ứng dụng và mở rộng trong tương lai thế nào?**
   - **Trả lời:** Sản phẩm đã sẵn sàng dùng thử trực tiếp tại `https://pyneath.vercel.app/#demo` (hỗ trợ cả Desktop và quét QR Mobile cho Hội đồng) và có tài liệu OpenAPI 3.1 chuẩn hóa để tích hợp ERP. Bốn hướng mở rộng thực tiễn gồm: (1) xác thực chứng thư số CA/OCSP/CRL & tra cứu API cổng Tổng cục Thuế, (2) đối chiếu 3 chiều PO – GRN – Hóa đơn hai chiều với MISA AMIS/SAP/Odoo, (3) fine-tune mô hình OCR tiếng Việt trên tập ảnh chụp điện thoại đa nhà phát hành, và (4) ứng dụng di động cho cấp duyệt chi.
5. **Câu hỏi phản biện chuyên sâu bổ sung: Nếu doanh nghiệp triển khai thật trên iPhone Safari và lượng hóa đơn tăng đột biến lên hàng chục nghìn tờ/ngày thì kiến trúc có nghẽn hay lỗi bảo mật cookie không?**
   - **Trả lời:** Về **iPhone Safari WebKit**, Verune đã định tuyến qua **Vercel Same-Origin Rewrite Proxy (`/api/v1/*` → Railway)** để cookie `HttpOnly` luôn là **First-Party** (không bị Apple ITP chặn `403`, SSE hoạt động ổn định `200 OK`), đồng thời bật `CDN-Cache-Control` cho dữ liệu demo công khai (`p50=113ms`, `p95=170ms`). Về **khả năng mở rộng**, hàng đợi PostgreSQL `FOR UPDATE SKIP LOCKED` cho phép chạy ngang nhiều worker song song an toàn mà không trùng job; bộ nhớ đệm SHA-256 LRU và **Smart-Skip `100%`** giữ 0 chi phí LLM cho hóa đơn XML/PDF vector rõ nét (`0,7–24,4ms`), và khi tích hợp VLM thì **Circuit Breaker `120s`** bảo vệ toàn hệ thống khỏi sụp đổ dây chuyền.

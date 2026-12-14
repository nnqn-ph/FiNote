# FINOTE – BÁO CÁO KIỂM THỬ TOÀN DIỆN & ĐÁNH GIÁ CHẤT LƯỢNG

**Ngày kiểm thử:** 14/12/2026  
**Phạm vi:** Kiểm thử thực tế End-to-End trên trình duyệt Chrome (Playwright), kiểm thử tích hợp Backend (`node:test`), đối chiếu trực tiếp cơ sở dữ liệu SQLite tách biệt (`audit_test.db`), kiểm tra UI/Responsive bằng ảnh chụp màn hình, và đánh giá hiệu năng bằng **Lighthouse**.  
**Nguyên tắc tuân thủ:** Không chỉnh sửa mã nguồn ứng dụng FiNote và không tác động tới `finote.db` dữ liệu thật của người dùng trong suốt quá trình audit.

---

## 1. TỔNG QUAN KẾT QUẢ KIỂM THỬ

### 1.1. Tóm tắt số liệu tổng hợp

| Chỉ số đánh giá | Kết quả |
|---|---:|
| **Tổng số hạng mục / test case trong báo cáo** | **35** |
| **PASS** | **24** |
| **FAIL** | **4** |
| **WARNING** | **5** |
| **NOT TESTED** | **2** |
| **Backend Automated Suite (`npm test` – `node:test`)** | **21 / 21 PASS** (3 suites, 0 fail, 0 skipped, `2120.9ms`) |
| **Playwright + Lighthouse Runner (`run_full_audit.js`)** | **29 checks** (`24 PASS`, `4 FAIL`, `1 WARNING`) + **4 Visual/DB Warnings** + **2 Not Tested** |

### 1.2. Điểm Lighthouse (Chạy trên Audit Server tách biệt)

| Hạng mục | Điểm số | Ghi chú đo thực tế |
|---|---:|---|
| **Performance** | **67 / 100** | `FCP: 3.7 s` · `LCP: 7.7 s` · `CLS: 0` · `TBT: 20 ms` |
| **Accessibility** | **100 / 100** | Đạt chuẩn nhãn, độ tương phản và ARIA trên màn hình khởi đầu |
| **Best Practices** | **100 / 100** | Không có lỗi console hay lỗ hổng cấu hình trình duyệt |
| **SEO** | **83 / 100** | Thiếu `<meta name="description">` và `/robots.txt` trả HTTP `500` |

### 1.3. Vị trí lưu trữ Log, Dữ liệu Test & Ảnh chụp màn hình (Artifact Audit)

- **Script kiểm thử tự động có thể chạy lại nhiều lần:**  
  `C:\Users\Admin\.gemini\antigravity\brain\e874f789-9692-4f2d-bb2a-431eebbacf48\scratch\audit_runner\run_full_audit.js`
- **Log kết quả JSON chi tiết:**  
  `C:\Users\Admin\.gemini\antigravity\brain\e874f789-9692-4f2d-bb2a-431eebbacf48\scratch\audit_runner\logs\audit_results.json`
- **Báo cáo Lighthouse JSON:**  
  `C:\Users\Admin\.gemini\antigravity\brain\e874f789-9692-4f2d-bb2a-431eebbacf48\scratch\audit_runner\logs\lighthouse.json`
- **Database kiểm thử tách biệt (không chạm DB người dùng thật):**  
  `C:\Users\Admin\.gemini\antigravity\brain\e874f789-9692-4f2d-bb2a-431eebbacf48\scratch\audit_runner\audit_test.db`
- **Thư mục Screenshots (16 ảnh chụp kiểm chứng thực tế):**  
  `C:\Users\Admin\.gemini\antigravity\brain\e874f789-9692-4f2d-bb2a-431eebbacf48\scratch\audit_runner\screenshots\`
  - `01_login_screen.png`, `02_dashboard_empty.png`, `03_transactions_list.png`, `04_dashboard_populated.png`, `05_budgets_alerts.png`, `06_goals_balance_split.png`, `07_recurring.png`, `08_reports_charts.png`, `09_import_preview.png`, `10_ai_analytics.png`, `11a_ai_floating_bubble.png`, `11b_ai_assistant_full.png`, `12_settings_dark_mode.png`, `12b_notifications_dark.png`, `13a_tablet_responsive.png`, `13b_mobile_drawer.png`, `13_mobile_responsive.png`.

---

## 2. BẢNG KẾT QUẢ CHI TIẾT THEO TỪNG MODULE

| Module | Test case | Kết quả | Mức độ lỗi | Mô tả |
|---|---|---|---|---|
| 1. Hệ thống & Runtime | Kiểm tra Console, PageException & API 5xx trong suốt phiên kiểm thử trình duyệt | **PASS** | None | Console errors: 0, Page errors: 0, Server 5xx trong các thao tác người dùng: 0. |
| 1. Đăng nhập & Tài khoản | Màn hình khởi đầu là trang Đăng nhập (không auto-login dev, ẩn bong bóng AI) | **PASS** | None | Trang đầu tiên hiển thị `#authScreen`, không xuất hiện floating AI bubble (`01_login_screen.png`). |
| 1. Đăng nhập & Tài khoản | Từ chối đăng nhập sai thông tin | **PASS** | None | Hiển thị toast lỗi rõ ràng: `"⚠️ Email/SĐT hoặc mật khẩu không chính xác."`. |
| 1. Đăng nhập & Tài khoản | Validation form đăng nhập rỗng | **PASS** | None | Báo lỗi inline tại `#loginEmailError`: `"Vui lòng nhập email hoặc số điện thoại."`. |
| 1. Đăng nhập & Tài khoản | Đăng ký tài khoản mới + Hash mật khẩu salted `scrypt` trong DB | **PASS** | None | Tạo User ID `2`, trường `password_hash` trong SQLite lưu đúng định dạng `scrypt:...`. |
| 1. Đăng nhập & Tài khoản | Luồng Quên mật khẩu OTP qua Email thực tế | **NOT TESTED** | None | Không có SMTP server/email thật trong môi trường local audit; logic tạo & xác thực OTP đã được bao phủ trong `tests/finote.test.js`. |
| 2. Dashboard | Tính toán Tổng số dư (`11.5M`), Tổng thu (`15M`), Tổng chi (`3.5M`) & Biểu đồ thực tế | **PASS** | None | Khớp 100% giao dịch trong DB; `dashOverviewChart` (`width=577`) và Dòng tiền gần đây (`3` mục) cập nhật đồng bộ (`04_dashboard_populated.png`). |
| 3. Quản lý Thu/Chi | Hiển thị Empty State khi tài khoản mới chưa có giao dịch | **PASS** | None | Hiển thị `.empty-state-box` kèm nút thêm giao dịch ngay. |
| 3. Quản lý Thu/Chi | Validation chặn số tiền `= 0` hoặc âm | **PASS** | None | Báo lỗi inline tại `#txModalAmountError`: `"Vui lòng nhập số tiền hợp lệ lớn hơn 0."`. |
| 3. Quản lý Thu/Chi | Quản lý Danh mục (Modal thêm & xóa danh mục tùy chỉnh) | **PASS** | None | Tạo và xóa thành công danh mục `"Cà phê Audit"`, đồng bộ với bảng `categories`. |
| 3. Quản lý Thu/Chi | Bảng `categories` dùng chung toàn hệ thống không tách theo `user_id` | **WARNING** | Medium | Danh mục tùy chỉnh được lưu vào bảng `categories` (`database.js:25-31`) không có `user_id`, nên có thể hiển thị cho tài khoản khác. |
| 3. Quản lý Thu/Chi | CRUD đầy đủ (Thu 15M, Chi 1.2M & 2.5M → sửa 2.3M, xóa 100K) + Tìm kiếm + Xóa lọc + Khớp DB | **PASS** | None | DB lưu chính xác Thu `15.000.000`, Chi `3.500.000` (3 giao dịch); tìm `"giày"` ra 1 dòng; Xóa lọc trả về 3 dòng (`03_transactions_list.png`). |
| 4. Ngân sách & Cảnh báo | Thiết lập ngân sách tháng (`5M`) / danh mục (`Mua sắm 2M`, `Ăn uống 1.5M`) + Cảnh báo `80%` & `>=100%` lưu DB | **PASS** | None | Đã ghi nhận 2 cảnh báo trong bảng `budget_alerts`: `115%` (ngưỡng 100) và `80%` (ngưỡng 80), hiển thị đủ 2 thẻ danh mục. |
| 4. Ngân sách & Cảnh báo | Lỗi xuống dòng vỡ bố cục trong `#budgetAlertsList` (`05_budgets_alerts.png`) | **WARNING** | Low | Các thẻ `<strong>` và text inline bị tách thành nhiều dòng đứng riêng lẻ (`Mua sắm` / `: Đã sử dụng` / `115%`). |
| 5. Mục tiêu tiết kiệm | Tách biệt đóng góp nội bộ (`1M`) vs ghi chi liên kết (`500K`), không trừ trùng & tự động kích hoạt lại mục tiêu tạm dừng | **PASS** | None | Tổng số dư `11.000.000đ`, Đã dành `1.500.000đ`, Số dư khả dụng `10.000.000đ`; mục tiêu `paused` tự chuyển về `Đang thực hiện` (`06_goals_balance_split.png`). |
| 6. Giao dịch định kỳ | Tạo lịch định kỳ tự chạy kỳ đến hạn & chống tạo trùng | **PASS** | None | Chạy lại bằng `#btnRunRecurringNow` ngay sau đó giữ nguyên `1` bản ghi trong `recurring_executions`. |
| 6. Giao dịch định kỳ | Cắt ngang cột Thao tác trên bảng Giao dịch định kỳ ở độ phân giải `1366px` | **FAIL** | Medium | Bảng bị tràn ngang (`scrollWidth=1184px > clientWidth=1016px`), các nút `Lịch sử`, `Sửa`, `Xóa` bị che khuất (`07_recurring.png`). |
| 7. Báo cáo & Biểu đồ | Báo cáo tổng quan khớp 100% giao dịch (`15M Thu`, `4.2M Chi`, `+10.8M Chênh lệch`, `9.8M Khả dụng`) + 2 biểu đồ render | **PASS** | None | Biểu đồ `varianceReportChart` (`577px`) và `categoryDonutChart` (`368px`) render dữ liệu thật từ DB. |
| 7. Báo cáo & Biểu đồ | Khối `"Phát hiện chi tiêu bất thường"` trên trang Báo cáo hiển thị `"undefined%"` | **FAIL** | High | Hiển thị chuỗi hỏng `"Khoản chi (1.200.000đ) ngày cao hơn undefined% trung bình nhóm ."` do lệch tên field với API (`08_reports_charts.png`). |
| 7 & 10. Giao diện KPI | Số tiền VNĐ ở lưới 5 thẻ KPI bị ngắt dòng giữa con số / tách ký tự `đ` | **WARNING** | Low | `15.000.000\nđ` và `+10.800.00\n0đ` bị xuống dòng gây khó đọc ở độ phân giải `1366px` (`08_reports_charts.png`, `10_ai_analytics.png`). |
| 8. Xuất CSV, Excel, PDF | Tải xuống thực tế file CSV, Excel (`.xlsx`) và PDF từ giao diện trình duyệt | **FAIL** | High | CSV (`650B`) và XLSX (`9217B`) hợp lệ, nhưng file PDF tải qua trình duyệt có tên `finote_report.pdf` với dung lượng **`0 bytes`** (trong khi API `/api/export/pdf` trả về `51.494 bytes` hợp lệ). |
| 9. Nhập dữ liệu CSV/Excel | Preview phân biệt dòng hợp lệ, cảnh báo trùng & chặn dòng âm; commit an toàn vào DB | **PASS** | None | Preview hiển thị `"Tổng dòng: 3 Hợp lệ: 2 Lỗi: 1 Nghi ngờ trùng: 1"`; commit tạo giao dịch ID `25` (`09_import_preview.png`). |
| 10. AI Analytics & Dự báo | Số liệu khớp thực tế (`15M Thu` / `4.255M Chi`) & guard từ chối dự báo khi `< 3` tháng lịch sử | **PASS** | None | Hiển thị đúng tổng kết và thông báo không đủ lịch sử (`0 tháng hoàn chỉnh trước 2026-12`), không bịa dự báo (`10_ai_analytics.png`). |
| 11. AI Assistant & Lịch sử | Hybrid Floating Bubble + Tab đầy đủ đồng bộ DB, tạo chat mới, tìm kiếm không dấu, phản hồi đúng số liệu | **PASS** | None | DB lưu `2` hội thoại và `4` tin nhắn cho User 1; bubble trả lời đúng `4.255.000đ`; tìm `"muc tieu"` lọc đúng `1` hội thoại (`11a_ai_floating_bubble.png`, `11b_ai_assistant_full.png`). |
| 11. AI Assistant UI | Viền đỏ `:user-invalid` xuất hiện trên ô nhập chat sau khi gửi tin nhắn và xóa rỗng input | **WARNING** | Low | Ô `#aiChatInput` và `#aiFloatInput` gắn `required`, sau khi gửi tin nhắn bị reset về rỗng nên dính style lỗi đỏ (`11b_ai_assistant_full.png`). |
| 11. AI Assistant (LLM) | Phản hồi diễn giải bằng **Gemini Cloud LLM** thực tế | **NOT TESTED** | None | Không truyền `GEMINI_API_KEY` trong môi trường kiểm thử tự động để bảo vệ key/quota; hệ thống hoạt động ổn định bằng bộ phân tích nội bộ. |
| 12. Cài đặt, Thông báo & Giao diện | Đổi mật khẩu & Validation xác nhận mật khẩu (Tab Bảo mật) | **PASS** | None | Chặn đúng trường hợp xác nhận sai (`"Xác nhận mật khẩu mới không trùng khớp."`) và đổi sang mật khẩu mới thành công. |
| 12. Cài đặt, Thông báo & Giao diện | Nút `"Đánh dấu đã đọc"` trên Popover Chuông thông báo bị ẩn vĩnh viễn | **FAIL** | Medium | Có `6` thông báo chưa đọc nhưng `#btnMarkAllNotifsRead` vẫn bị ẩn (`12b_notifications_dark.png`). |
| 12. Cài đặt, Thông báo & Giao diện | Cập nhật hồ sơ, đổi tiền tệ (`USD` → `VND`), đánh dấu đọc thông báo & Dark Mode bền vững qua F5 | **PASS** | None | Sau `F5`, giữ nguyên `dark-mode`, tên `"Audit User Updated"` và các thông báo còn lại khớp DB (`12_settings_dark_mode.png`). |
| 13. Sidebar & Điều hướng | Sidebar mở rộng mặc định, đủ 10 nhãn, không tràn ngang & không vỡ icon | **PASS** | None | Hiển thị đủ 10 nhãn điều hướng, không lỗi icon ảnh, tràn ngang `0px`. |
| 13. Sidebar & Điều hướng | Thu gọn / mở rộng Sidebar mượt mà | **PASS** | None | Chiều rộng thu gọn `72px`, mở rộng `236px`. |
| Tính toàn vẹn & Bảo mật | Phân tách dữ liệu hoàn toàn giữa 2 tài khoản | **PASS** | None | Tài khoản 2 mới tạo có số dư `0đ` và `0` hội thoại AI. |
| Tính toàn vẹn & Bảo mật | Khôi phục đầy đủ giao dịch (`10.745.000đ`), mật khẩu mới, Sáng/Tối và lịch sử AI khi đăng nhập lại | **PASS** | None | Đăng nhập lại Tài khoản 1 bằng mật khẩu mới khôi phục đúng `10.745.000đ`, `dark-mode`, và `2` cuộc hội thoại AI. |
| 4. Kiểm thử Giao diện | Layout Desktop (`1366px`), Tablet (`820px`), Mobile (`390px`) & Mobile Drawer | **PASS** | None | Overflow ngang = `0px` trên cả 3 kích thước; 0 ảnh lỗi; Mobile Drawer đóng mở hoạt động đúng (`13a_tablet_responsive.png`, `13b_mobile_drawer.png`, `13_mobile_responsive.png`). |
| 5. Lighthouse Hiệu năng | Đánh giá Performance, Accessibility, Best Practices, SEO | **WARNING** | Medium | Performance `67` (`FCP 3.7s`, `LCP 7.7s`), SEO `83` (`/robots.txt` trả HTTP `500` `Not Found`), Accessibility `100`, Best Practices `100`. |

---

## 3. CHI TIẾT CÁC LỖI & CẢNH BÁO CẦN KHẮC PHỤC (ƯU TIÊN THEO MỨC ĐỘ)

### LỖI 1 (FAIL – High): Tải xuống báo cáo PDF trên trình duyệt cho file 0 bytes (`finote_report.pdf`)
- **Các bước tái hiện:**
  1. Đăng nhập FiNote có giao dịch, vào mục **Báo cáo** (`#viewReports`).
  2. Bấm nút **📄 Xuất PDF** (`#btnExportPdf`).
- **Kết quả mong đợi:** Trình duyệt tải xuống file `finote_report_YYYY-MM-DD.pdf` có dung lượng > 1KB, mở được nội dung PDF tiếng Việt.
- **Kết quả thực tế:** Toast hiển thị `"Đã xuất tệp finote_report.pdf"`, nhưng file Playwright nhận được là `finote_report.pdf` với **size `0 bytes`** (`dlResults.pdf: { filename: "finote_report.pdf", size: 0, head: "" }`), dù gọi trực tiếp HTTP `GET /api/export/pdf?period=month&month=2026-12` trả về HTTP `200`, `Content-Disposition: attachment; filename=finote_report_2026-12-14.pdf` và `51.494 bytes` (`%PDF-1.3`).
- **Nguyên nhân:** Trong `downloadAuthenticatedFile()`, hàm gọi `a.click(); a.remove(); URL.revokeObjectURL(objUrl);` **đồng bộ ngay lập tức** ở dòng kế tiếp mà không trì hoãn thu hồi URL. Với tệp PDF dung lượng lớn hơn và xử lý MIME PDF của Chrome, bộ quản lý tải xuống đọc `blob:` URL ở tick sau khi `objUrl` đã bị thu hồi.
- **File code & vị trí liên quan:** `public/js/stage2.js` dòng `863–890` (cụ thể dòng `884–886`).
- **Hướng khắc phục đề xuất:** Trì hoãn `URL.revokeObjectURL(objUrl)` bằng `setTimeout(() => URL.revokeObjectURL(objUrl), 2000)` sau `a.click()`, đồng thời kiểm tra lại việc phân tích header `Content-Disposition` trong `stage2.js:874-876`.

---

### LỖI 2 (FAIL – High): Khối "Phát hiện chi tiêu bất thường" trên trang Báo cáo hiển thị `"undefined%"`
- **Các bước tái hiện:**
  1. Tạo các giao dịch chi vượt ngưỡng và mở trang **Báo cáo** (`#viewReports`).
  2. Quan sát khung đỏ `⚠️ Phát hiện chi tiêu bất thường` (`#anomalyNoticeBox`).
- **Kết quả mong đợi:** Hiển thị tiêu đề, danh mục, số tiền và lý do cảnh báo bất thường rõ ràng từ dữ liệu thật.
- **Kết quả thực tế:** Giao diện hiển thị hàng loạt dòng sai cấu trúc (`08_reports_charts.png`):
  - `Khoản chi (1.200.000đ) ngày cao hơn undefined% trung bình nhóm .`
  - `Khoản chi (2.300.000đ) ngày cao hơn undefined% trung bình nhóm .`
- **Nguyên nhân:** `stage2.js` gọi API Stage 3 `GET /api/ai/anomalies` (`routes/ai.js:54-75`), vốn trả về các đối tượng của bảng `anomaly_alerts` (`database.js:208-227`) dùng các trường `title`, `reason`, `related_category`, `period_key`, `amount`, `baseline_amount`, `deviation_percent`. Tuy nhiên phần render ở `stage2.js:682` vẫn đọc các trường cũ `a.description`, `a.date`, `a.spikeRatio`, `a.category_name` (đều `undefined`).
- **File code & vị trí liên quan:** `public/js/stage2.js` dòng `674–686`, `routes/ai.js` dòng `69–74`, `database.js` dòng `208–227`.
- **Hướng khắc phục đề xuất:** Cập nhật template ở `public/js/stage2.js:681-683` sử dụng đúng `a.title`, `a.reason`, `a.related_category`, `a.period_key`, `a.deviation_percent` (kèm fallback an toàn nếu vắng trường).

---

### LỖI 3 (FAIL – Medium): Nút "Đánh dấu đã đọc" tất cả trong Popover Chuông thông báo không bao giờ hiện
- **Các bước tái hiện:**
  1. Tạo cảnh báo ngân sách/bất thường để chuông header (`#btnHeaderBell`) hiện badge số lượng chưa đọc (ví dụ `6`).
  2. Nhấn vào biểu tượng chuông ở góc trên bên phải.
- **Kết quả mong đợi:** Nút `"Đánh dấu đã đọc"` (`#btnMarkAllNotifsRead`) xuất hiện ở phần header của popover thông báo.
- **Kết quả thực tế:** Có 6 thông báo chưa đọc (`12b_notifications_dark.png`), nhưng nút `#btnMarkAllNotifsRead` vẫn bị ẩn hoàn toàn (`isVisible() === false`).
- **Nguyên nhân:** Thẻ `<button id="btnMarkAllNotifsRead">` trong HTML khai báo `style="font-size: 0.75rem; display: none;"`, còn logic JavaScript chỉ đổi `markAllBtn.hidden = unreadCount === 0;` mà không xóa `style.display = 'none'`. Quy tắc CSS inline `display: none` luôn ghi đè thuộc tính HTML `hidden`.
- **File code & vị trí liên quan:** `public/index.html` dòng `226` và `public/js/app.js` dòng `987–989`.
- **Hướng khắc phục đề xuất:** Bỏ `display: none;` khỏi inline `style` của `#btnMarkAllNotifsRead` trong `public/index.html:226` (dùng thuộc tính `hidden` thuần) hoặc đồng bộ `markAllBtn.style.display = unreadCount > 0 ? 'inline-block' : 'none';` trong `public/js/app.js:988`.

---

### LỖI 4 (FAIL – Medium): Cột "Thao tác" trong bảng Giao dịch định kỳ bị cắt mất trên Desktop `1366px`
- **Các bước tái hiện:**
  1. Mở trang **Giao dịch định kỳ** (`#viewRecurring`) ở viewport `1366x860`.
  2. Tạo tối thiểu 1 lịch định kỳ.
- **Kết quả mong đợi:** Toàn bộ 4 nút thao tác (`Tạm dừng`/`Tiếp tục`, `Lịch sử`, `Sửa`, `Xóa`) hiển thị đầy đủ, không bị cắt khuất.
- **Kết quả thực tế:** Bảng tràn chiều rộng (`scrollWidth = 1184px > clientWidth = 1016px`), làm các nút `Lịch sử`, `Sửa`, `Xóa` bị cắt khuất bên phải (`07_recurring.png`).
- **Nguyên nhân:** Bảng dùng class `.tx-table-custom` có `table-layout: fixed; width: 100%;` mà không khai báo tỷ lệ `<colgroup>` cho 7 cột, dẫn đến 7 cột bị chia đều (~14.2%/cột ≈ 140px), trong khi cột `col-actions` chứa 4 nút nằm ngang (`white-space: nowrap`) rộng hơn 140px.
- **File code & vị trí liên quan:** `public/css/style.css` dòng `1085–1088` và `1147–1151`; `public/js/stage2.js` dòng `547–554`; `public/index.html` bảng `#viewRecurring`.
- **Hướng khắc phục đề xuất:** Đặt `table-layout: auto` riêng cho bảng định kỳ hoặc thêm `<colgroup>` phân bổ độ rộng rộng hơn cho cột Thao tác kèm `flex-wrap: wrap` trong `td.col-actions`.

---

### CẢNH BÁO 5 (WARNING – Medium): Route không tồn tại như `/robots.txt` trả HTTP `500` và hiệu năng Lighthouse `LCP 7.7s`
- **Kết quả thực tế:**
  - Lighthouse SEO đạt `83/100` vì `GET /robots.txt` trả về **HTTP `500`** với log server `Server error: Not Found`.
  - Lighthouse Performance đạt `67/100` (`FCP: 3.7s`, `LCP: 7.7s`, `unused-javascript ~244 KiB`, `modern-image-formats ~627 KiB`, chưa bật nén HTTP text compression).
- **Nguyên nhân:**
  1. Ở SPA fallback, lệnh `res.sendFile(path.resolve(__dirname, 'public', 'index.html'))` chạy khi thư mục chứa dự án nằm trong đường dẫn có thư mục bắt đầu bằng dấu chấm (`.gemini`). Thư viện `send` của Express mặc định chặn dotfiles (`dotfiles: 'ignore'`), phát sinh `NotFoundError (404)` chuyển thẳng vào global error handler trả mã **`500`** cho mọi URL lạ như `/robots.txt`.
  2. Ảnh mascot màn hình đăng nhập nặng (~600KB PNG), CSS/JS chưa minify và chưa dùng `compression()`.
- **File code & vị trí liên quan:** `server.js` dòng `855–871` (cụ thể dòng `862`).
- **Hướng khắc phục đề xuất:** Thêm tệp `public/robots.txt`, dùng `res.sendFile('index.html', { root: path.join(__dirname, 'public') })` (tránh bị tính là dotfile khi truyền đường dẫn tương đối + `root`), nén ảnh PNG sang WebP và bật middleware nén gzip/brotli.

---

### CẢNH BÁO 6 (WARNING – Medium): Danh mục tùy chỉnh lưu ở bảng dùng chung không gắn `user_id`
- **Mô tả:** Bảng `categories` chỉ gồm `(id, name, type, icon, color)` không có khóa ngoại `user_id`. Danh mục mới tạo từ tài khoản A sẽ xuất hiện trong danh sách chọn danh mục của tài khoản B.
- **File code & vị trí liên quan:** `database.js` dòng `25–31`.
- **Hướng khắc phục đề xuất:** Nếu triển khai đa người dùng thực tế, bổ sung cột `user_id INTEGER NULL` (giá trị `NULL` cho danh mục mặc định hệ thống, giá trị `userId` cho danh mục riêng) và lọc theo `(user_id IS NULL OR user_id = ?)` ở các route `/api/categories`.

---

### CẢNH BÁO 7 (WARNING – Low): Vỡ bố cục dòng trong `#budgetAlertsList` (`05_budgets_alerts.png`)
- **Mô tả:** `stage2.js:124` tạo `<div class="notif-item warn"><strong>...</strong>: Đã sử dụng <strong>...%</strong>...</div>`, nhưng `.notif-item` được định nghĩa `display: flex; flex-direction: column; gap: 6px;` cho popover chuông thông báo, làm các thẻ `<strong>` rớt thành từng dòng rời rạc.
- **File code & vị trí liên quan:** `public/js/stage2.js` dòng `123–127`, `public/css/style.css` dòng `3774–3777`.
- **Hướng khắc phục đề xuất:** Bọc toàn bộ câu thông báo trong một thẻ `<div>` hoặc `<span>` con bên trong `.notif-item.warn`.

---

### CẢNH BÁO 8 (WARNING – Low): Số tiền lớn trên thẻ KPI lưới 5 cột bị ngắt dòng (`08_reports_charts.png`, `10_ai_analytics.png`)
- **Mô tả:** Tại độ phân giải `1366px`, các giá trị `15.000.000đ` và `+10.800.000đ` trong `.reports-summary-grid` và tầng Tổng kết AI bị tách chữ `đ` hoặc ngắt giữa chữ số (`+10.800.00` / `0đ`).
- **File code & vị trí liên quan:** `public/css/style.css` dòng `2757–2762` và rule `.kpi-card-value`.
- **Hướng khắc phục đề xuất:** Sử dụng `font-size: clamp(1.1rem, 1.5vw, 1.45rem); white-space: nowrap;` cho `.reports-summary-grid .kpi-card-value` hoặc chuyển sang lưới 3 cột + 2 cột ở màn hình `< 1440px`.

---

### CẢNH BÁO 9 (WARNING – Low): Viền đỏ `:user-invalid` trên ô nhập chat AI sau khi gửi (`11b_ai_assistant_full.png`)
- **Mô tả:** `#aiChatInput` và `#aiFloatInput` có thuộc tính HTML `required`. Sau khi gửi câu hỏi và JS xóa rỗng giá trị ô nhập, trình duyệt đánh dấu input ở trạng thái `:user-invalid`, kích hoạt rule `.form-control-pill:user-invalid { border-color: #ef4444 !important; }` khiến ô chat có viền đỏ ngay cả khi chưa nhập lỗi.
- **File code & vị trí liên quan:** `public/index.html` dòng `1286`, `1328`; `public/css/style.css` dòng `1853–1857`.
- **Hướng khắc phục đề xuất:** Bỏ thuộc tính `required` trên 2 input chat (vì JS đã kiểm tra chuỗi rỗng khi submit) hoặc loại trừ `.ai-chat-input-bar .form-control-pill:user-invalid` khỏi CSS viền đỏ.

---

## 4. ĐÁNH GIÁ TỔNG THỂ & THỨ TỰ ƯU TIÊN KHẮC PHỤC

1. **Ưu tiên 1 (Sửa ngay – ảnh hưởng tính năng cốt lõi):**
   - Sửa lỗi tải PDF 0 bytes trên trình duyệt tại `public/js/stage2.js:886`.
   - Sửa map field hiển thị khối cảnh báo bất thường `undefined%` ở trang Báo cáo tại `public/js/stage2.js:682`.
2. **Ưu tiên 2 (Sửa trong đợt kế tiếp – UX & Chuẩn HTTP):**
   - Sửa nút `#btnMarkAllNotifsRead` bị ẩn do `style="display: none"` tại `public/index.html:226` / `public/js/app.js:988`.
   - Sửa lỗi cắt cột Thao tác trên bảng Giao dịch định kỳ ở `1366px`.
   - Khắc phục `res.sendFile` dotfile `500` trên `/robots.txt` tại `server.js:862` và nén ảnh đăng nhập để cải thiện LCP/SEO Lighthouse.
3. **Ưu tiên 3 (Hoàn thiện mỹ quan & đa người dùng):**
   - Sửa vỡ dòng `#budgetAlertsList`, ngắt dòng KPI 5 cột, bỏ `:user-invalid` trên ô chat AI, và cô lập `categories` theo `user_id`.

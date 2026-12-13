# Token Usage Monitor

Dashboard trên cloud để **theo dõi lượng token, request và tình trạng tài khoản** của CLIProxyAPI từ bất kỳ đâu. Proxy và tài khoản ChatGPT/Codex vẫn chạy trên máy của bạn; máy chỉ **đẩy số liệu** lên dashboard này.

- Trang giới thiệu (landing) ở `/`, đăng nhập ở `/login`, dashboard ở `/usage`
- Chỉ để xem, có đăng nhập; tuỳ chọn điều khiển từ xa có giới hạn (bật / tắt / khởi động lại proxy)
- Không có dependency, chỉ cần Node.js ≥ 20

## Tính năng

| Nhóm | Chi tiết |
|---|---|
| Token | Tổng token, input mới / input cached / output, reasoning, tỉ lệ cache, số liệu hôm nay |
| Request | Số request, tỉ lệ thành công, request/phút, độ trễ p50/p95, thời gian tới token đầu |
| Biểu đồ | Token và request theo thời gian: 1 giờ, 24 giờ, 7, 30, 90 ngày |
| Phân tích | Theo model, tài khoản, API key client (đã che), endpoint; request gần đây; lỗi thường gặp |
| Tài khoản | Trạng thái, hết quota / tạm nghỉ, bộ đếm thành công/lỗi, tín hiệu quota |
| Khác | Xuất CSV, giao diện sáng/tối, dùng được trên điện thoại |
| Điều khiển từ xa | Bật / Tắt / Khởi động lại proxy, phải nhập lại mật khẩu, có nhật ký thao tác (tắt mặc định) |

## Cách hoạt động

```
  Máy của bạn                                         Render (cloud)
 ┌───────────────────────────────┐   HTTPS + SYNC_TOKEN   ┌──────────────────────────┐
 │ CLIProxyAPI (proxy, tài khoản)│                        │ token-usage-monitor      │
 │        ▲  usage queue         │  ── đẩy số liệu ─────▶ │  /        landing        │
 │        │                      │     mỗi 10 giây        │  /login   đăng nhập      │
 │ GUI local (app / web :8318)   │                        │  /usage   dashboard      │
 │  mục "Đồng bộ cloud"          │  ◀── lấy lệnh (nếu bật)│  hàng đợi lệnh + nhật ký │
 └───────────────────────────────┘                        └──────────────────────────┘
```

Cloud **không bao giờ kết nối vào máy bạn**. Máy chủ động gửi dữ liệu và (nếu bạn cho phép) chủ động hỏi xem có lệnh nào không.

## Bảo mật

**Được gửi lên cloud:** số token, tên model, email tài khoản, API key client đã che (`sk-c…ocal`), độ trễ, mã lỗi và trích đoạn lỗi, trạng thái proxy.

**Không bao giờ rời khỏi máy:** token đăng nhập ChatGPT/OAuth, `config.yaml`, API key đầy đủ, management key.

- Đăng nhập bằng một tài khoản admin; mật khẩu so sánh bằng scrypt + so sánh thời gian hằng
- Sai mật khẩu 5 lần → khoá IP 15 phút (dùng chung cho đăng nhập và xác nhận lệnh)
- Cookie phiên `HttpOnly`, `SameSite=Lax`, `Secure` khi chạy HTTPS; chống CSRF; CSP và các security header
- API đồng bộ chỉ nhận `SYNC_TOKEN`; dữ liệu được kiểm tra, làm sạch, giới hạn 5 MB / 5000 bản ghi mỗi lần
- Điều khiển từ xa: chỉ 3 lệnh, phải bật trên máy, nhập lại mật khẩu, mỗi lệnh chạy một lần, quá 2 phút thì huỷ, ghi nhật ký (không ghi mật khẩu)

Giữ kín `SYNC_TOKEN`: người có token có thể gửi số liệu giả lên dashboard (nhưng không ra lệnh được).

## Deploy lên Render

1. Trên [Render](https://dashboard.render.com): **New → Blueprint**, chọn repo này (hoặc mở `https://render.com/deploy?repo=https://github.com/lythanhlap/token-usage-monitor`).
2. Nhập **`ADMIN_PASSWORD`**: dài, ngẫu nhiên, ít nhất 10 ký tự. `SYNC_TOKEN` được Render tự sinh.
3. Bấm **Apply**, chờ trạng thái **Live**. Link: `https://token-usage-monitor.onrender.com` (Render có thể thêm hậu tố nếu tên đã có người dùng).
4. Vào **Environment**, sao chép **`SYNC_TOKEN`**.

Gói **free**: server ngủ sau ~15 phút không truy cập (lần mở đầu chậm 30–60 giây) và ổ đĩa bị xoá khi khởi động lại; máy bạn sẽ tự đẩy lại toàn bộ lịch sử (90 ngày). Muốn lưu bền: dùng gói trả phí, bật `disk` trong `render.yaml` và đặt `DATA_DIR=/var/data`.

## Kết nối máy của bạn

1. Mở GUI local (app **CLIProxy Usage** hoặc http://127.0.0.1:8318).
2. Mục **6. Đồng bộ lên cloud**: nhập URL Render và `SYNC_TOKEN`, tích **Bật đồng bộ tự động**, bấm **Kiểm tra kết nối** rồi **Lưu**.
3. (Tuỳ chọn) tích **Cho phép điều khiển từ xa** để bật/tắt/khởi động lại proxy từ dashboard. Bỏ tích là tắt ngay.
4. Bật proxy **từ GUI** (để GUI đọc được usage), dùng proxy như bình thường; số liệu xuất hiện trên cloud sau khoảng 10 giây.

## Chạy thử trên máy

```bash
ADMIN_PASSWORD='mat-khau-dai-10+' SYNC_TOKEN='token-it-nhat-24-ky-tu-abcdef' PORT=8320 node server.mjs
```

Mở http://127.0.0.1:8320, đăng nhập `admin`. Trong mục *Đồng bộ cloud* của GUI local dùng URL `http://127.0.0.1:8320` và token trên (http chỉ được phép với localhost).

## Biến môi trường

| Biến | Bắt buộc | Mô tả |
|---|---|---|
| `ADMIN_PASSWORD` | ✓ | Mật khẩu admin, ≥ 10 ký tự |
| `SYNC_TOKEN` | ✓ | Token đồng bộ cho máy local, ≥ 24 ký tự |
| `ADMIN_USERNAME` | | Tên đăng nhập, mặc định `admin` |
| `PORT` | | Cổng, mặc định `10000` |
| `HOST` | | Địa chỉ lắng nghe, mặc định `0.0.0.0` |
| `DATA_DIR` | | Thư mục dữ liệu, mặc định `./data` |
| `TRUST_PROXY` | | `1` khi chạy sau reverse proxy (Render) để lấy IP thật |

## Cập nhật

Repo này được sinh từ `gui/cloud/` trong dự án CLIProxyAPI local:

```bash
node gui/cloud/build-bundle.mjs
cd gui/cloud/dist-bundle && git add -A && git commit -m "..." && git push
```

Render tự deploy lại sau mỗi lần push.

## Xử lý sự cố

| Hiện tượng | Cách xử lý |
|---|---|
| Dashboard trống | Kiểm tra mục *Đồng bộ cloud* đã bật và "Kiểm tra kết nối" thành công; proxy phải được bật từ GUI và đã có request |
| "Máy local chưa đồng bộ trong X phút" | Máy tắt, GUI không chạy, hoặc mất mạng |
| Kiểm tra kết nối báo 401 | `SYNC_TOKEN` sai, sao chép lại từ Render |
| Đăng nhập báo bị khoá | Sai mật khẩu 5 lần, chờ 15 phút |
| Nút điều khiển từ xa bị mờ | Chưa tích "Cho phép điều khiển từ xa" trên máy, hoặc máy offline > 60 giây |

Chi tiết kỹ thuật: [DEPLOY.md](DEPLOY.md).

# Token Usage Monitor

Dashboard trên cloud để **theo dõi token, request, hạn mức còn lại và tình trạng tài khoản** của CLIProxyAPI từ bất kỳ đâu. Proxy và tài khoản AI vẫn chạy trên máy của bạn; app **CLIProxy Usage** trên máy chỉ **đẩy số liệu** lên dashboard này. Bản đang chạy: https://token-usage-monitor.onrender.com

- Trang giới thiệu (landing) ở `/` — có mục **Tải app** (bộ cài / portable, luôn trỏ tới bản `gui-v*` mới nhất) và **video hướng dẫn** cài đặt, cấu hình & sử dụng; đăng nhập ở `/login`, đăng ký ở `/signup`, dashboard ở `/usage`, tài khoản ở `/account`
- **Nhiều người dùng**: ai cũng tự đăng ký được (email + mật khẩu hoặc Google), mỗi tài khoản chỉ thấy dữ liệu của mình
- App trên máy đăng nhập bằng nút **Đăng nhập để đồng bộ**, không cần copy token
- Tuỳ chọn điều khiển từ xa có giới hạn (bật / tắt / khởi động lại proxy)
- Node.js ≥ 20; dependency duy nhất là `pg` (chỉ dùng khi đặt `DATABASE_URL`)

## Tính năng

| Nhóm | Chi tiết |
|---|---|
| Token | Tổng token, input mới / input cached / output, reasoning, tỉ lệ cache, số liệu hôm nay |
| Request | Số request, tỉ lệ thành công, request/phút, độ trễ p50/p95, thời gian tới token đầu |
| Biểu đồ | Token và request theo thời gian: 1 giờ, 24 giờ, 7, 30, 90 ngày |
| Phân tích | Theo provider, model, tài khoản, **gói** (Codex Plus / Pro, Claude Max…), API key client (đã che), endpoint; request gần đây; lỗi thường gặp |
| Hạn mức | Mỗi tài khoản Codex / Claude còn bao nhiêu % trong 5 giờ và trong tuần, khi nào làm mới (theo request gần nhất qua proxy) |
| Tài khoản | Trạng thái, hết quota / tạm nghỉ, bộ đếm thành công/lỗi |
| Khác | Tour hướng dẫn 🧭, xuất CSV, giao diện sáng/tối, dùng được trên điện thoại |
| Điều khiển từ xa | Bật / Tắt / Khởi động lại proxy trên từng máy, phải xác nhận lại mật khẩu (hoặc đăng nhập Google gần đây), có nhật ký thao tác (tắt mặc định) |

## Cách hoạt động

```
  Máy của bạn                                         Render (cloud)
 ┌───────────────────────────────┐ HTTPS + token của máy  ┌──────────────────────────┐
 │ CLIProxyAPI (proxy, tài khoản)│                        │ token-usage-monitor      │
 │        ▲  usage queue         │  ── đẩy số liệu ─────▶ │  /        landing        │
 │        │                      │     mỗi 10 giây        │  /login   đăng nhập      │
 │ GUI local (app / web :8318)   │                        │  /usage   dashboard      │
 │  mục "Đồng bộ cloud"          │  ◀── lấy lệnh (nếu bật)│  hàng đợi lệnh + nhật ký │
 └───────────────────────────────┘                        └──────────────────────────┘
```

Cloud **không bao giờ kết nối vào máy bạn**. Máy chủ động gửi dữ liệu và (nếu bạn cho phép) chủ động hỏi xem có lệnh nào không. Mỗi máy có token riêng, nhận được khi bấm **Đăng nhập để đồng bộ** → **Cho phép**; `SYNC_TOKEN` chỉ còn là cách cũ cho máy của admin.

## Bảo mật

**Được gửi lên cloud:** số token, tên model, email và tên gói của tài khoản, tín hiệu hạn mức, API key client đã che (`sk-c…ocal`), độ trễ, mã lỗi và trích đoạn lỗi, trạng thái proxy, tên máy.

**Không bao giờ rời khỏi máy:** token đăng nhập OAuth của các tài khoản AI, `config.yaml`, API key đầy đủ, management key, nội dung prompt.

- Mỗi người dùng chỉ thấy dữ liệu của các máy đã liên kết với tài khoản của mình
- Mật khẩu băm bằng scrypt (salt riêng), so sánh thời gian hằng; đăng nhập Google chỉ nhận email đã xác minh
- Sai mật khẩu 5 lần → khoá IP 15 phút (dùng chung cho đăng nhập, xác nhận lệnh và xoá tài khoản)
- Cookie phiên `HttpOnly`, `SameSite=Lax`, `Secure` khi chạy HTTPS; chống CSRF; CSP và các security header
- Liên kết máy: mã dùng một lần (5 phút) + PKCE, chỉ chuyển về địa chỉ loopback; token máy lưu dạng băm, huỷ được ở trang **Tài khoản & máy tính**
- API đồng bộ chỉ nhận token của máy (hoặc `SYNC_TOKEN` cách cũ); dữ liệu được kiểm tra, làm sạch, giới hạn 5 MB / 5000 bản ghi mỗi lần, tối đa 20 máy và `MAX_RECORDS_PER_ACCOUNT` bản ghi mỗi tài khoản
- Điều khiển từ xa: chỉ 3 lệnh, phải bật trên máy, xác nhận lại, mỗi lệnh chạy một lần, quá 2 phút thì huỷ, ghi nhật ký (không ghi mật khẩu)

Giữ kín `SYNC_TOKEN` (nếu dùng): người có token có thể gửi số liệu giả vào tài khoản admin (nhưng không ra lệnh được).

## Deploy lên Render

1. Trên [Render](https://dashboard.render.com): **New → Blueprint**, chọn repo này (hoặc mở `https://render.com/deploy?repo=https://github.com/lythanhlap/token-usage-monitor`).
2. Nhập **`ADMIN_PASSWORD`** (tuỳ chọn, tài khoản quản trị dựng sẵn, ≥ 10 ký tự). `SYNC_TOKEN` được Render tự sinh (cách kết nối cũ cho máy của admin).
3. Bấm **Apply**, chờ trạng thái **Live**. Link: `https://token-usage-monitor.onrender.com` (Render có thể thêm hậu tố nếu tên đã có người dùng).

### Lưu trữ bền: Postgres miễn phí (bắt buộc khi có nhiều người dùng)

Gói **free** của Render xoá ổ đĩa mỗi lần khởi động lại, nghĩa là mất hết tài khoản đã đăng ký. Hãy dùng Postgres:

1. Tạo database miễn phí trên [Neon](https://neon.tech) (hoặc Supabase): **New project** → sao chép **connection string** dạng `postgresql://user:pass@host/db?sslmode=require`.
2. Trên Render → service → **Environment** → thêm `DATABASE_URL` = chuỗi trên → **Save** (Render tự deploy lại).
3. Bảng được tạo tự động ở lần chạy đầu. Log hiện `storage: postgres` là đúng.

### Đăng nhập bằng Google (tuỳ chọn)

1. Vào [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → tạo project → **OAuth consent screen**: chọn *External*, điền tên app và email, scope chỉ cần `email`, `profile`, `openid` → **Publish app** (không cần Google duyệt với các scope này).
2. **Credentials → Create credentials → OAuth client ID** → loại *Web application* → **Authorized redirect URIs**: `https://token-usage-monitor.onrender.com/auth/google/callback`.
3. Trên Render thêm `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` và `PUBLIC_URL=https://token-usage-monitor.onrender.com`.
4. Trang đăng nhập/đăng ký sẽ hiện nút **Đăng nhập bằng Google**.

Gói **free** còn ngủ sau ~15 phút không truy cập (lần mở đầu chậm 30–60 giây).

## Kết nối máy của bạn

1. Mở GUI local (app **CLIProxy Usage** hoặc http://127.0.0.1:8318), mục **Đồng bộ cloud**.
2. Bấm **Đăng nhập để đồng bộ** → trình duyệt mở trang cloud → đăng nhập hoặc đăng ký → bấm **Cho phép**. Máy nhận token riêng và tự bật đồng bộ. Mỗi máy liên kết hiện trong trang **Tài khoản & máy tính**, huỷ liên kết được bất cứ lúc nào.
   - Cách cũ (admin): mở **Nâng cao**, nhập URL Render và `SYNC_TOKEN`, bấm **Lưu**.
3. (Tuỳ chọn) tích **Cho phép điều khiển từ xa** để bật/tắt/khởi động lại proxy từ dashboard. Bỏ tích là tắt ngay.
4. Bật proxy **từ GUI** (để GUI đọc được usage), dùng proxy như bình thường; số liệu xuất hiện trên cloud sau khoảng 10 giây.

## Chạy thử trên máy

```bash
ADMIN_PASSWORD='mat-khau-dai-10+' SYNC_TOKEN='token-it-nhat-24-ky-tu-abcdef' PORT=8320 node server.mjs
```

Mở http://127.0.0.1:8320, đăng ký một tài khoản hoặc đăng nhập `admin`. Trong mục *Đồng bộ cloud* của GUI local, mở **Nâng cao** và đặt URL `http://127.0.0.1:8320` (http chỉ được phép với localhost), rồi bấm **Đăng nhập để đồng bộ**. Không có `DATABASE_URL` thì dữ liệu nằm trong `DATA_DIR`.

## Biến môi trường

| Biến | Bắt buộc | Mô tả |
|---|---|---|
| `DATABASE_URL` | nên có | Postgres (Neon/Supabase). Không có thì lưu file trong `DATA_DIR` |
| `ADMIN_PASSWORD` | | Tài khoản quản trị dựng sẵn, ≥ 10 ký tự |
| `SYNC_TOKEN` | | Token chung kiểu cũ cho máy của admin, ≥ 24 ký tự (cần `ADMIN_PASSWORD`) |
| `ADMIN_USERNAME` | | Tên đăng nhập admin, mặc định `admin` |
| `ALLOW_SIGNUP` | | `0` để tắt đăng ký mới (mặc định bật) |
| `MAX_USERS` | | Giới hạn số tài khoản, mặc định `1000` |
| `MAX_RECORDS_PER_ACCOUNT` | | Số bản ghi tối đa mỗi tài khoản, mặc định `200000`; mỗi tài khoản tối đa 20 máy |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | | Bật đăng nhập bằng Google |
| `PUBLIC_URL` | | URL công khai, dùng làm redirect URI của Google |
| `PORT` | | Cổng, mặc định `10000` |
| `HOST` | | Địa chỉ lắng nghe, mặc định `0.0.0.0` |
| `DATA_DIR` | | Thư mục dữ liệu, mặc định `./data` |
| `TRUST_PROXY` | | `1` khi chạy sau reverse proxy (Render) để lấy IP thật |
| `DOWNLOAD_REPO` | | Repo GitHub chứa bản cài app (mặc định `lythanhlap/CLIProxyAPI`); `/download/setup` và `/download/portable` chuyển tới bản `gui-v*` mới nhất |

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
| Dashboard trống | Kiểm tra mục *Đồng bộ cloud* trong app đã đăng nhập và không báo lỗi; proxy phải được bật từ app và đã có request |
| *Hạn mức còn lại* báo "Chưa có số liệu" | Tài khoản chưa có request nào đi qua proxy kể từ khi proxy bật |
| Nút tải app chuyển tới trang release thay vì tải thẳng | Không lấy được thông tin release từ GitHub; trang release vẫn có đủ file |
| "Máy local chưa đồng bộ trong X phút" | Máy tắt, GUI không chạy, hoặc mất mạng |
| Kiểm tra kết nối báo 401 | `SYNC_TOKEN` sai (cách cũ), hoặc máy đã bị huỷ liên kết: bấm **Đăng nhập để đồng bộ** lại |
| Đăng ký xong, hôm sau mất tài khoản | Chưa đặt `DATABASE_URL`: gói free xoá ổ đĩa khi khởi động lại |
| Google báo `redirect_uri_mismatch` | Redirect URI trong Google Console phải đúng `<PUBLIC_URL>/auth/google/callback` |
| Đăng nhập báo bị khoá | Sai mật khẩu 5 lần, chờ 15 phút |
| Nút điều khiển từ xa bị mờ | Chưa tích "Cho phép điều khiển từ xa" trên máy, hoặc máy offline > 60 giây |

Chi tiết kỹ thuật: [DEPLOY.md](DEPLOY.md).

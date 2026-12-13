# CLIProxy — Bảng điều khiển & theo dõi token usage

Bộ công cụ đi kèm **CLIProxyAPI** để quản lý nhiều tài khoản ChatGPT / Codex, xoay vòng tự động và **theo dõi lượng token, request, độ trễ, tình trạng tài khoản** — trên máy, trong app desktop, hoặc từ xa qua cloud.

> English developer notes: [README.md](README.md)
>
> **Mới dùng lần đầu?** Xem [ONBOARDING_VI.md](ONBOARDING_VI.md) — hướng dẫn 8 bước có ảnh minh hoạ. GUI cũng tự mở trình hướng dẫn ở lần chạy đầu (mở lại từ mục *Hướng dẫn* trên thanh bên).

## Thành phần

| Thành phần | Dùng để | Mở bằng |
|---|---|---|
| **Bản web local** | Điều khiển proxy + xem usage trên trình duyệt | `start-usage-web.bat` → http://127.0.0.1:8318 |
| **App desktop** "CLIProxy Usage" | Giống bản web, trong cửa sổ riêng, thu nhỏ xuống khay | Shortcut trên Desktop hoặc `CLIProxyUsage.exe` |
| **Dashboard cloud** | Xem usage từ điện thoại / máy khác, có đăng nhập; điều khiển từ xa có giới hạn | `https://<tên>.onrender.com` (repo `token-usage-monitor`) |

Proxy và tài khoản ChatGPT **luôn ở trên máy bạn**. Bản web và app desktop dùng chung một server (cổng 8318) nên số liệu không bị chia đôi.

## Yêu cầu

- Windows 10/11
- [Node.js](https://nodejs.org) ≥ 20 (cho bản web; app desktop đã đóng gói sẵn)
- `cli-proxy-api.exe` (xem phần **Cài đặt**); `config.yaml` được tạo tự động

## Cài đặt

Dành cho người mới, chỉ cần Windows 10/11 (64-bit):

1. **Tải proxy**: vào [trang phát hành CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/releases/latest), tải `CLIProxyAPI_<phiên bản>_windows_amd64.zip`, giải nén vào một thư mục (ví dụ `C:\CLIProxy`). Thư mục phải có `cli-proxy-api.exe`.
2. **Tải app** ở [bản phát hành CLIProxy Usage](https://github.com/lythanhlap/CLIProxyAPI/releases/latest):
   - `CLIProxyUsage-<version>-portable.exe`: chép **vào cùng thư mục** với `cli-proxy-api.exe` rồi chạy, không cần cài.
   - hoặc `CLIProxyUsage-<version>-setup.exe`: cài vào máy, có shortcut ngoài Desktop. Lần đầu mở, chọn thư mục chứa `cli-proxy-api.exe` (app sẽ nhớ).
3. Nếu Windows SmartScreen cảnh báo (app chưa ký số), bấm **More info → Run anyway**. Có thể đối chiếu mã SHA256 trong `SHA256SUMS.txt` của bản phát hành.
4. Lần đầu chạy, app tự tạo `config.yaml` với API key và mật khẩu quản lý **ngẫu nhiên**, bật sẵn thống kê usage.
5. Làm tiếp theo phần **Bắt đầu nhanh** bên dưới.

**Bản web (không cần cài)**: cần [Node.js](https://nodejs.org) ≥ 20. Clone repo, đặt `cli-proxy-api.exe` vào thư mục gốc repo (tải như bước 1 hoặc build: `go build -o cli-proxy-api.exe ./cmd/server`), chạy `start-usage-web.bat`.

**Gỡ cài đặt**: *Settings → Apps* (bản cài) hoặc xoá file portable. Dữ liệu nằm ở `config.yaml`, `usage-data\` (cạnh `cli-proxy-api.exe`), `%USERPROFILE%\.cli-proxy-api` (token tài khoản) và `%APPDATA%\CLIProxy Usage`.

## Bắt đầu nhanh

1. **Mở bảng điều khiển**: chạy `start-usage-web.bat` (hoặc mở app *CLIProxy Usage*).
2. **Thêm tài khoản** (mục *Tài khoản*): chọn provider (ChatGPT/Codex, Claude, Antigravity, Google AI Ultra, xAI, GitHub Copilot, Kimi, Devin, Meta…), chọn cách đăng nhập rồi bấm *+ Đăng nhập*
   - *Mở trình duyệt*: đăng nhập bình thường
   - *Lấy link*: copy link, mở bằng cửa sổ ẩn danh / profile khác để thêm tài khoản thứ 2, 3…
   - *Mã thiết bị*: nhập mã hiển thị (Copilot luôn dùng cách này)
   - Vertex AI: mở *Nhập Vertex AI service account* và chọn file JSON
   - Provider dùng API key (Gemini, OpenRouter/OpenAI-compatible…): thêm ở mục *API key*
3. **Bật proxy** (mục *Tổng quan*): bấm *▶ Khởi động Proxy*. ⚠️ Luôn bật proxy **từ GUI** — GUI mới đọc được số liệu usage.
4. **Kết nối client** (mục *Kết nối client*): bấm nút cấu hình cho Codex CLI, Claude Code hoặc Gemini CLI, rồi mở Terminal mới.
5. Bấm **Gửi request thử** trong trình hướng dẫn (bước 6) để kiểm tra toàn bộ đường đi, rồi mở **Tổng quan usage** ở thanh bên trái để xem số liệu.

Client khác (Cursor, Cline, script…) dùng endpoint `http://127.0.0.1:<cổng>/v1` với API key ở mục *Kết nối client* (hoặc *Cấu hình*).

## Trang Điều khiển proxy

Trang chia thành các mục trên thanh bên trái (địa chỉ dạng `/#accounts`, `/#config`…). Thanh trạng thái phía trên luôn hiện proxy bật/tắt và cổng, số tài khoản theo trạng thái, token hôm nay và số client đã kết nối.

| Mục | Chức năng |
|---|---|
| Tổng quan | Danh sách bắt đầu nhanh (tự đánh dấu ✓), hoạt động gần đây, và: Bật / tắt / khởi động lại, kiểm tra danh sách model |
| Tài khoản | Đăng nhập mọi provider (trình duyệt / link / mã thiết bị, proxy đăng nhập tuỳ chọn), nhập Vertex, xem trạng thái & quota, bật/tắt, làm mới token, kiểm tra, xem model, quota plugin, xoá |
| Cấu hình (cơ bản) | Chiến lược chia tải, số lần thử lại, cổng, API key, mật khẩu quản lý, session-affinity, thư mục token. Chỉ sửa các khoá này, **giữ nguyên** các mục khác của config.yaml |
| Kết nối client | Codex CLI (`~/.codex/config.toml`), Claude Code (`~/.claude/settings.json`), Gemini CLI (`~/.gemini/.env`) — luôn sao lưu file cũ; endpoint + API key (đã che) cho client khác |
| Nhật ký | Log trực tiếp của GUI, proxy, đăng nhập, usage, cloud |
| Đồng bộ cloud | URL + token của dashboard cloud, bật đồng bộ, cho phép điều khiển từ xa |
| API key | Gemini, Claude, Codex, Vertex, xAI, Meta, OpenAI-compatible (OpenRouter…): thêm / xoá / bật-tắt; key luôn được che |
| Cấu hình (nâng cao) | Proxy upstream chung, bật/tắt log, tuỳ chọn định tuyến, alias & loại trừ model theo kênh, trình sửa YAML thô có kiểm tra cú pháp, tự sao lưu (giữ 10 bản) và khôi phục |
| Công cụ | Xem log proxy, log lỗi request, model theo provider, làm mới catalog, reset cooldown/quota, plugin, phiên bản mới nhất |

Khi proxy do GUI bật đang chạy, mọi thay đổi đi qua API quản lý v8 (proxy tự kiểm tra và nạp lại). Khi proxy tắt, GUI chạy `cli-proxy-api.exe --<provider>-login` để đăng nhập và sửa trực tiếp file (config.yaml được sao lưu trước mỗi lần ghi).

## Trang Tổng quan usage

- **Tổng token**: input mới / input cached / output, reasoning, tỉ lệ cache, số liệu hôm nay
- **Chỉ số**: số request, tỉ lệ thành công, request/phút, độ trễ p50/p95, thời gian tới token đầu
- **Biểu đồ** token và request theo 1 giờ / 24 giờ / 7 / 30 / 90 ngày (rê chuột để xem chi tiết)
- **Lọc theo provider** (ô chọn trên cùng) và **xếp hạng** theo provider, model, tài khoản, API key client, endpoint
- **Tình trạng tài khoản** mọi provider: active / tạm nghỉ / hết quota, bộ đếm thành công–lỗi, chip quota (Codex, Antigravity, Gemini, Claude…) và thời điểm thử lại
- **Request gần đây** (lọc theo model, chỉ lỗi) và **lỗi thường gặp**
- **Xuất CSV**, **Xoá lịch sử**, giao diện **sáng / tối**

Dữ liệu lưu ở `usage-data\usage.jsonl`, giữ 90 ngày.

## App desktop

- Cài: `gui\desktop\dist\CLIProxyUsage-<version>-setup.exe` (hoặc dùng bản portable `CLIProxyUsage.exe` đặt cạnh `cli-proxy-api.exe`).
- Lần đầu mở, nếu không tìm thấy `cli-proxy-api.exe` app sẽ hỏi thư mục và ghi nhớ.
- Đóng cửa sổ → app thu xuống khay. Menu khay: mở dashboard, mở bảng điều khiển, mở trong trình duyệt, **Thoát (dừng proxy)**.
- Nếu bản web đang chạy, app dùng chung server đó.

## Theo dõi từ xa (cloud)

```
 Máy bạn (proxy + GUI)  ── HTTPS, mỗi 10 giây ──▶  Dashboard cloud (Render)
                        ◀── lấy lệnh (nếu bật) ──  landing / đăng nhập / dashboard
```

1. Deploy repo `token-usage-monitor` lên Render (*New → Blueprint*), đặt `ADMIN_PASSWORD`, sao chép `SYNC_TOKEN`. Chi tiết: [cloud/README.md](cloud/README.md), [cloud/DEPLOY.md](cloud/DEPLOY.md).
2. Mục **6. Đồng bộ lên cloud**: nhập URL + token → *Kiểm tra kết nối* → tích *Bật đồng bộ tự động* → *Lưu*.
3. Mở link Render, đăng nhập `admin`.

**Điều khiển từ xa** (tuỳ chọn, mặc định tắt): tích *Cho phép điều khiển từ xa* ở mục *Đồng bộ cloud* → trên dashboard cloud có nút **Bật / Tắt / Khởi động lại** proxy, phải nhập lại mật khẩu, mỗi thao tác được ghi nhật ký. Chỉ 3 lệnh này — không thể sửa config hay xoá tài khoản từ xa.

**Dữ liệu gửi lên cloud**: số token, model, email tài khoản, API key đã che, độ trễ, lỗi rút gọn, trạng thái proxy. **Không bao giờ gửi**: token đăng nhập ChatGPT, `config.yaml`, API key đầy đủ.

Chạy thử cloud ngay trên máy: xem mục *Chạy thử trên máy* trong [cloud/README.md](cloud/README.md).

## Xem bản web từ máy khác trong mạng LAN

Sửa `start-usage-web.bat`, bỏ `rem` ở hai dòng:

```bat
set CLIPROXY_GUI_HOST=0.0.0.0
set CLIPROXY_GUI_TOKEN=mot-token-dai-ngau-nhien
```

Mở `http://<IP-máy>:8318/usage?token=<token>` một lần (trình duyệt sẽ nhớ). Không đặt token thì server từ chối chạy, vì trang điều khiển có quyền xoá tài khoản và sửa config.

## Cấu hình liên quan

`config.yaml` cần bật thống kê usage (GUI đã tự thêm):

```yaml
observability:
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
```

Biến môi trường của GUI:

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CLIPROXY_GUI_PORT` | `8318` | Cổng bảng điều khiển |
| `CLIPROXY_GUI_HOST` | `127.0.0.1` | Địa chỉ lắng nghe (khác loopback thì bắt buộc có token) |
| `CLIPROXY_GUI_TOKEN` | | Token truy cập khi mở ra LAN |
| `CLIPROXY_ROOT` | thư mục cha của `gui` | Nơi có `cli-proxy-api.exe` và `config.yaml` |
| `CLIPROXY_USAGE_DIR` | `<root>\usage-data` | Nơi lưu số liệu usage và cài đặt đồng bộ |
| `CLIPROXY_MANAGEMENT_KEY` | | Management key khi proxy được chạy riêng, không qua GUI |
| `CLIPROXY_CLOUD_URL` / `CLIPROXY_CLOUD_TOKEN` | | Ghi đè cài đặt đồng bộ ở mục *Đồng bộ cloud* |

## Xử lý sự cố

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| Bấm *Khởi động Proxy* nhưng proxy tắt ngay | Cổng proxy (mặc định 8317) bị chương trình khác chiếm, ví dụ IDE Antigravity. Đổi *Cổng Proxy* ở mục *Cấu hình*, lưu, bật lại; cấu hình lại Codex CLI ở mục *Kết nối client* |
| Usage báo "Chưa có management key" | Proxy không được bật từ GUI. Tắt proxy đang chạy riêng rồi bật lại từ GUI, hoặc đặt `CLIPROXY_MANAGEMENT_KEY` |
| Usage trống | Chưa có request nào đi qua proxy tới tài khoản thật (request bị từ chối ngay, ví dụ sai model, không được ghi) |
| Tài khoản "Tạm nghỉ" / "Hết quota" | Bị giới hạn tạm thời; proxy tự chuyển tài khoản khác, xem thời điểm reset ở thẻ tài khoản |
| Cloud: "Máy local chưa đồng bộ trong X phút" | Máy tắt, GUI không chạy, hoặc mất mạng |
| Cloud: Kiểm tra kết nối báo 401 | `SYNC_TOKEN` sai |
| Cloud: đăng nhập bị khoá | Sai mật khẩu 5 lần, chờ 15 phút |
| Nút điều khiển từ xa bị mờ | Chưa tích *Cho phép điều khiển từ xa*, hoặc máy offline > 60 giây |

## Cấu trúc thư mục

```
start-usage-web.bat      chạy bản web local
usage-data\              số liệu usage, cài đặt đồng bộ
gui\
  server.mjs             server bảng điều khiển (cổng 8318)
  usage-store.mjs        thu thập & tổng hợp usage
  cloud-sync.mjs         đẩy số liệu / nhận lệnh từ cloud
  index.html usage.html  hai trang giao diện; theme.css, shell.js dùng chung
  desktop\               app Electron (npm run build)
  cloud\                 dashboard cloud; build-bundle.mjs → dist-bundle\ (repo token-usage-monitor)
  tests\                 kiểm thử tự động
```

## Dành cho người phát triển

```bash
node --test gui/tests/                       # chạy toàn bộ test
cd gui/desktop && npm install && npm run build   # build app desktop
node gui/cloud/build-bundle.mjs              # tạo gói deploy cloud
cd gui/cloud/dist-bundle && git add -A && git commit -m "..." && git push   # cập nhật Render
```

Báo cáo kiểm thử và bảo mật: [cloud/BUILD_NOTES.md](cloud/BUILD_NOTES.md), [cloud/VERIFY_REPORT.md](cloud/VERIFY_REPORT.md).

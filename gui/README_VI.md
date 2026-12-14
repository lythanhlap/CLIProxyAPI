# CLIProxy Usage — bảng điều khiển & theo dõi token cho CLIProxyAPI

App đi kèm **CLIProxyAPI** để quản lý nhiều tài khoản AI (ChatGPT / Codex, Claude, Gemini, Antigravity, Copilot…), bật proxy xoay vòng tài khoản, và **theo dõi token, request, độ trễ, hạn mức còn lại** — ngay trên máy hoặc từ điện thoại qua dashboard cloud.

- **Tải app (Windows):** https://token-usage-monitor.onrender.com/#download, hoặc [trang phát hành](https://github.com/lythanhlap/CLIProxyAPI/releases/latest)
- **Video hướng dẫn:** *cài đặt* (1:23) và *cấu hình & sử dụng* (1:40), xem ở mục Tải app của trang trên hoặc mục *Video hướng dẫn* trong app
- **Dashboard cloud:** https://token-usage-monitor.onrender.com

> English developer notes: [README.md](README.md) · Hướng dẫn có ảnh: [ONBOARDING_VI.md](ONBOARDING_VI.md)

## Thành phần

| Thành phần | Dùng để | Mở bằng |
|---|---|---|
| **App desktop** "CLIProxy Usage" | Điều khiển proxy, quản lý tài khoản, xem usage; thu nhỏ xuống khay | Shortcut trên Desktop / Start menu, hoặc file portable |
| **Bản web local** | Giống app, mở trong trình duyệt | `start-usage-web.bat` → http://127.0.0.1:8318 |
| **Dashboard cloud** | Xem usage từ mọi thiết bị, mỗi người một tài khoản; điều khiển từ xa có giới hạn | https://token-usage-monitor.onrender.com |

Proxy và token đăng nhập các tài khoản AI **luôn ở trên máy bạn**. Máy chỉ gửi số liệu usage lên cloud khi bạn đăng nhập đồng bộ.

## Cài đặt

Cần Windows 10/11 (64-bit). App là bảng điều khiển cho `cli-proxy-api.exe`, nên cần cả hai:

1. **Tải proxy:** vào [trang phát hành CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/releases/latest), tải `CLIProxyAPI_<phiên bản>_windows_amd64.zip` và giải nén vào một thư mục, ví dụ `D:\CLIProxy`.
2. **Tải app** ở [mục Tải app](https://token-usage-monitor.onrender.com/#download):
   - **Bộ cài** (`CLIProxyUsage-<phiên bản>-setup.exe`, khuyên dùng): bấm *Install* với thư mục mặc định. Lần đầu mở, app hỏi thư mục chứa `cli-proxy-api.exe`: chọn thư mục ở bước 1 (app sẽ nhớ).
   - **Bản portable** (`CLIProxyUsage-<phiên bản>-portable.exe`): đặt cạnh `cli-proxy-api.exe` rồi chạy, không cần cài.
3. Nếu Windows SmartScreen cảnh báo (app chưa ký số), bấm **More info → Run anyway**. Có thể đối chiếu mã trong `SHA256SUMS.txt` của bản phát hành.
4. Lần đầu chạy, app tự tạo `config.yaml` cạnh `cli-proxy-api.exe` với API key và mật khẩu quản lý **ngẫu nhiên**, bật sẵn thống kê usage, rồi mở **trình thiết lập** dẫn từng bước.

### macOS (beta)

Bản Mac được build và kiểm thử tự động trên máy macOS của GitHub (chip Apple Silicon và Intel) nhưng **chưa được thử trên máy Mac thật** và **chưa ký số với Apple**. Cần macOS 12 trở lên.

1. **Tải proxy:** ở [trang phát hành CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI/releases/latest), tải `CLIProxyAPI_<phiên bản>_darwin_aarch64.tar.gz` (chip M1, M2, M3…) hoặc `…_darwin_amd64.tar.gz` (Intel), mở file để giải nén vào một thư mục, ví dụ `~/CLIProxy`. Thư mục phải có file `cli-proxy-api`.
2. **Tải app** ở [mục Tải app](https://token-usage-monitor.onrender.com/#download): `CLIProxyUsage-<phiên bản>-mac-arm64.dmg` (chip M) hoặc `-mac-x64.dmg` (Intel). Mở file `.dmg`, kéo **CLIProxy Usage** vào **Applications**.
3. Lần đầu mở, macOS chặn vì app chưa ký số: vào **System Settings → Privacy & Security**, kéo xuống bấm **Open Anyway** rồi xác nhận. Nếu macOS báo app "bị hỏng" (damaged), chạy trong Terminal: `xattr -cr "/Applications/CLIProxy Usage.app"` rồi mở lại.
4. App hỏi thư mục chứa `cli-proxy-api`: chọn thư mục ở bước 1. App tự cấp quyền chạy và gỡ cờ quarantine cho file proxy.
5. Dùng như trên Windows. Khi cấu hình Codex CLI, app ghi API key của proxy thẳng vào `~/.codex/config.toml` (macOS không có `setx`).

**Bản web (không cần cài):** cần [Node.js](https://nodejs.org) ≥ 20. Clone repo, đặt `cli-proxy-api.exe` vào thư mục gốc repo (tải như bước 1, hoặc build: `go build -o cli-proxy-api.exe ./cmd/server`), chạy `start-usage-web.bat`.

**Gỡ cài đặt:** *Settings → Apps* (bản cài) hoặc xoá file portable. Dữ liệu nằm ở `config.yaml` và `usage-data\` (cạnh `cli-proxy-api.exe`), `%USERPROFILE%\.cli-proxy-api` (token tài khoản) và `%APPDATA%\CLIProxy Usage`.

## Bắt đầu nhanh

Trình thiết lập (tự mở lần đầu, mở lại bằng *Mở hướng dẫn* ở thẻ *Bắt đầu nhanh*) đi qua đúng các bước này và tự đánh dấu ✓ khi xong:

1. **Thêm tài khoản** (mục *Tài khoản*): chọn provider, chọn cách đăng nhập rồi bấm *+ Đăng nhập*
   - *Mở trình duyệt*: đăng nhập bình thường
   - *Lấy link*: mở link bằng cửa sổ ẩn danh / profile khác để thêm tài khoản thứ 2, 3…
   - *Mã thiết bị*: nhập mã hiển thị (Copilot luôn dùng cách này)
   - Vertex AI: *Nhập Vertex AI service account*; provider dùng API key (Gemini, OpenRouter…): mục *API key*
2. **Bật proxy** (mục *Tổng quan*): *▶ Khởi động Proxy*. ⚠️ Luôn bật proxy **từ app** — app mới đọc được số liệu usage.
3. **Kết nối client** (mục *Kết nối client*): một nút cho Codex CLI, Claude Code hoặc Gemini CLI, rồi mở Terminal mới. Client khác (Cursor, Cline, script…) dùng `http://127.0.0.1:<cổng>/v1` với API key hiện ở mục này.
4. **Gửi request thử** trong trình thiết lập để kiểm tra toàn bộ đường đi, rồi mở **Tổng quan usage** trên thanh bên.
5. (Tuỳ chọn) **Đồng bộ cloud:** xem phần *Xem usage từ xa* bên dưới.

## Hướng dẫn ngay trong app

- **🧭 Hướng dẫn** (góc trên trang điều khiển và trang usage): tour làm nổi bật từng chức năng kèm thẻ giải thích; bấm *Tiếp →* / *← Trước*, phím ← →, Esc để thoát.
- **Video hướng dẫn** (thanh bên, thẻ *Bắt đầu nhanh*, trình thiết lập): 2 tab — *Cấu hình & sử dụng* (thêm tài khoản, cấu hình, bật proxy, kết nối Codex, xem usage theo gói và hạn mức) và *Cài đặt & đồng bộ* (từ lúc tải app đến khi đăng nhập đồng bộ).
- **Trình thiết lập**: 8 bước có kiểm tra tự động.

## Trang Điều khiển proxy

Thanh trạng thái phía trên luôn hiện proxy bật/tắt và cổng, số tài khoản theo trạng thái, token hôm nay và số client đã kết nối.

| Mục | Chức năng |
|---|---|
| Tổng quan | Bật / tắt / khởi động lại proxy, kiểm tra model, danh sách *Bắt đầu nhanh*, hoạt động gần đây |
| Tài khoản | Đăng nhập mọi provider (trình duyệt / link / mã thiết bị, proxy đăng nhập tuỳ chọn), nhập Vertex; xem gói, trạng thái, quota; bật/tắt, làm mới token, kiểm tra, xem model, xoá |
| API key | Gemini, Claude, Codex, Vertex, xAI, Meta, OpenAI-compatible: thêm / xoá / bật-tắt; key luôn được che |
| Kết nối client | Cấu hình 1 nút cho Codex CLI (`~/.codex/config.toml`), Claude Code (`~/.claude/settings.json`), Gemini CLI (`~/.gemini/.env`), luôn sao lưu file cũ. Codex CLI tự chuyển theo proxy: proxy bật → đi qua CLIProxy; proxy tắt (hoặc thoát app) → dùng lại đăng nhập ChatGPT của Codex |
| Cấu hình | Cổng, API key, mật khẩu quản lý, chiến lược xoay vòng, thử lại, session-affinity, thư mục token; nâng cao: proxy upstream, log, alias & loại trừ model, trình sửa YAML có kiểm tra cú pháp, sao lưu & khôi phục |
| Công cụ | Log proxy, log lỗi request, model theo provider, làm mới catalog, reset cooldown/quota, plugin, kiểm tra phiên bản |
| Nhật ký | Log trực tiếp của app, proxy, đăng nhập, usage, cloud |
| Đồng bộ cloud | Đăng nhập để đồng bộ, đăng xuất, cho phép điều khiển từ xa |

Khi proxy đang chạy, mọi thay đổi đi qua API quản lý v8 (proxy tự kiểm tra và nạp lại). Khi proxy tắt, app sửa trực tiếp file; `config.yaml` luôn được sao lưu trước mỗi lần ghi.

## Trang Tổng quan usage

Có trên app, bản web và dashboard cloud; lọc theo khoảng thời gian (1 giờ → 90 ngày) và theo provider.

- **Tổng token**: input mới / cached / output, reasoning, tỉ lệ cache, số liệu hôm nay
- **Chỉ số request**: số request, tỉ lệ thành công, độ trễ p50/p95, thời gian tới token đầu
- **Biểu đồ** token / request theo thời gian
- **Phân bổ** theo provider, model, tài khoản, **gói** (ví dụ Codex Plus, Codex Pro, Claude Max), API key client, endpoint
- **Hạn mức còn lại** của từng tài khoản Codex / Claude: còn bao nhiêu % trong **5 giờ** và trong **tuần**, khi nào được làm mới; tài khoản sắp hết được xếp lên đầu
- **Tình trạng tài khoản**: active / tạm nghỉ / hết quota, bộ đếm thành công–lỗi, thời điểm thử lại
- **Request gần đây** (lọc model, chỉ lỗi), **lỗi thường gặp**, **xuất CSV**, giao diện **sáng / tối**

Về hạn mức: số liệu lấy từ header mà OpenAI / Anthropic trả về ở **request gần nhất đi qua proxy**, nên chỉ cập nhật khi tài khoản được dùng (mỗi dòng ghi "cập nhật X phút trước"). Gemini, Antigravity và provider dùng API key không báo hạn mức.

Dữ liệu usage lưu ở `usage-data\usage.jsonl`, giữ 90 ngày.

## Xem usage từ xa (cloud)

```
 Máy bạn (proxy + app)  ── HTTPS, mỗi 10 giây ──▶  token-usage-monitor.onrender.com
                        ◀── lấy lệnh (nếu bật) ──  landing · đăng nhập · dashboard
```

1. Trong app, mục **Đồng bộ cloud**, bấm **🔑 Đăng nhập để đồng bộ**.
2. Trình duyệt mở trang cloud: đăng nhập, hoặc **đăng ký** bằng email / Google, rồi bấm **Cho phép**. Máy nhận token riêng và tự bật đồng bộ.
3. Mở https://token-usage-monitor.onrender.com trên điện thoại hay máy khác, đăng nhập cùng tài khoản để xem usage.

Mỗi tài khoản cloud chỉ thấy dữ liệu các máy của mình; trang **Tài khoản & máy tính** để huỷ liên kết máy hoặc xoá tài khoản. Muốn dùng server cloud riêng: mở **Nâng cao** trong mục *Đồng bộ cloud* và đổi URL (cách tự deploy: [cloud/README.md](cloud/README.md)).

**Điều khiển từ xa** (tuỳ chọn, mặc định tắt): tích *Cho phép điều khiển từ xa* trong mục *Đồng bộ cloud* → dashboard cloud có nút **Bật / Tắt / Khởi động lại** proxy (chọn máy nếu có nhiều máy), phải xác nhận lại mật khẩu (hoặc đăng nhập Google trong 15 phút gần nhất), mọi lệnh được ghi nhật ký. Chỉ 3 lệnh này — không sửa được config hay xoá tài khoản từ xa.

**Được gửi lên cloud:** số token, model, email và **tên gói** của tài khoản, tín hiệu hạn mức, API key client đã che, độ trễ, lỗi rút gọn, trạng thái proxy. **Không bao giờ gửi:** token đăng nhập các tài khoản AI, `config.yaml`, API key đầy đủ, management key, nội dung prompt.

## Xem bản web từ máy khác trong mạng LAN

Sửa `start-usage-web.bat`, bỏ `rem` ở hai dòng:

```bat
set CLIPROXY_GUI_HOST=0.0.0.0
set CLIPROXY_GUI_TOKEN=mot-token-dai-ngau-nhien
```

Mở `http://<IP-máy>:8318/usage?token=<token>` một lần (trình duyệt sẽ nhớ). Không đặt token thì server từ chối chạy, vì trang điều khiển có quyền xoá tài khoản và sửa config.

## Cấu hình liên quan

`config.yaml` cần bật thống kê usage (app tự thêm):

```yaml
observability:
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 3600
```

| Biến môi trường | Mặc định | Ý nghĩa |
|---|---|---|
| `CLIPROXY_GUI_PORT` | `8318` | Cổng bảng điều khiển |
| `CLIPROXY_GUI_HOST` | `127.0.0.1` | Địa chỉ lắng nghe (khác loopback thì bắt buộc có token) |
| `CLIPROXY_GUI_TOKEN` | | Token truy cập khi mở ra LAN |
| `CLIPROXY_ROOT` | thư mục cha của `gui` | Nơi có `cli-proxy-api.exe` và `config.yaml` |
| `CLIPROXY_USAGE_DIR` | `<root>\usage-data` | Nơi lưu số liệu usage và cài đặt đồng bộ |
| `CLIPROXY_MANAGEMENT_KEY` | | Management key khi proxy được chạy riêng, không qua app |
| `CLIPROXY_DEFAULT_CLOUD_URL` | `https://token-usage-monitor.onrender.com` | Server cloud mặc định cho nút *Đăng nhập để đồng bộ* |
| `CLIPROXY_CLOUD_URL` / `CLIPROXY_CLOUD_TOKEN` | | Ghi đè cài đặt đồng bộ (cách cũ, dùng `SYNC_TOKEN`) |

## Xử lý sự cố

| Hiện tượng | Nguyên nhân / cách xử lý |
|---|---|
| Bấm *Khởi động Proxy* nhưng proxy tắt ngay | Cổng proxy (mặc định 8317) bị chương trình khác chiếm. Đổi *Cổng Proxy* ở mục *Cấu hình*, lưu, bật lại; cấu hình lại client ở mục *Kết nối client* |
| Usage báo "Chưa có management key" | Proxy không được bật từ app. Tắt proxy đang chạy riêng rồi bật lại từ app, hoặc đặt `CLIPROXY_MANAGEMENT_KEY` |
| Tắt proxy thì Codex CLI báo lỗi kết nối | Bản ≥ 1.2.4 tự chuyển Codex về đăng nhập ChatGPT khi proxy dừng. Bản cũ: chạy `codex -c model_provider=openai` |
| Codex báo `legacy profile = "cliproxy"` | Codex bản mới đổi định dạng: bấm *⚡ Cấu hình Codex CLI* một lần (bản ≥ 1.2.3) |
| Usage trống | Chưa có request nào đi qua proxy tới tài khoản thật (request bị từ chối ngay, ví dụ sai model, không được ghi) |
| *Hạn mức còn lại* báo "Chưa có số liệu" | Tài khoản chưa có request nào kể từ khi proxy bật; gửi 1 request qua tài khoản đó |
| Tài khoản "Tạm nghỉ" / "Hết quota" | Bị giới hạn tạm thời; proxy tự chuyển tài khoản khác, xem giờ làm mới ở thẻ *Hạn mức còn lại* |
| Cloud: "Máy local chưa đồng bộ trong X phút" | Máy tắt, app không chạy, hoặc mất mạng |
| Cloud: báo 401 / mất kết nối sau khi huỷ liên kết | Bấm **Đăng nhập để đồng bộ** lại |
| Cloud: đăng nhập bị khoá | Sai mật khẩu 5 lần, chờ 15 phút |
| Nút điều khiển từ xa bị mờ | Chưa tích *Cho phép điều khiển từ xa*, hoặc máy offline > 60 giây |

## Cấu trúc thư mục

```
start-usage-web.bat       chạy bản web local
usage-data\               số liệu usage, cài đặt đồng bộ
gui\
  server.mjs              server bảng điều khiển (cổng 8318)
  usage-store.mjs         thu thập & tổng hợp usage
  cloud-sync.mjs          đăng nhập đồng bộ, đẩy số liệu, nhận lệnh từ cloud
  index.html usage.html   trang điều khiển và trang usage
  theme.css shell.js      giao diện và thanh bên dùng chung
  tour.js quota.js        tour hướng dẫn; đọc hạn mức & tên gói
  install-guide.mp4       video hướng dẫn cài đặt (dùng chung cho app và landing)
  usage-guide.mp4         video hướng dẫn cấu hình & sử dụng
  desktop\                app Electron (npm run build)
  cloud\                  dashboard cloud; build-bundle.mjs → dist-bundle\ (repo token-usage-monitor)
  tests\                  kiểm thử tự động
```

## Dành cho người phát triển

```bash
node --test gui/tests/                            # chạy toàn bộ test
cd gui/desktop && npm install && npm run build    # build app desktop
node gui/cloud/build-bundle.mjs                   # tạo gói deploy cloud
cd gui/cloud/dist-bundle && git add -A && git commit -m "..." && git push   # cập nhật Render
```

Báo cáo kiểm thử và bảo mật: [cloud/BUILD_NOTES.md](cloud/BUILD_NOTES.md), [cloud/VERIFY_REPORT.md](cloud/VERIFY_REPORT.md).

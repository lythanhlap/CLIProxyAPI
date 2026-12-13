# Hướng dẫn bắt đầu với CLIProxy GUI

Tài liệu này đi qua 8 bước, từ lúc mới tải về đến khi xem được thống kê usage. Bạn có thể làm theo bản viết này hoặc dùng **trình hướng dẫn trong app**. Lần đầu mở GUI, trình hướng dẫn tự hiện lên. Sau đó, mở lại bất cứ lúc nào từ mục **Hướng dẫn** ở thanh bên trái.

> Ảnh chụp màn hình trong tài liệu dùng dữ liệu mẫu (tài khoản `@example.com`, thư mục `Z:\CLIProxy`). Trên máy bạn, đường dẫn và tài khoản sẽ khác.

![Trình hướng dẫn tự mở khi chạy lần đầu](docs/img/wizard-1-exe.png)

Mỗi bước có một ô kiểm tra. GUI hỏi lại trạng thái mỗi 3 giây và **tự chuyển ô sang ✓ xanh** khi bước đó xong, nên bạn không phải bấm "kiểm tra". Bên trái là danh sách 8 bước; bấm vào bước nào để nhảy tới bước đó.

Hộp **"Không tự mở lại"** quyết định trình hướng dẫn có tự bật lên ở lần mở sau hay không. Lựa chọn này được lưu trong trình duyệt và trong `usage-data/gui-settings.json`.

## Bước 1 — Tìm `cli-proxy-api.exe`

GUI điều khiển file `cli-proxy-api.exe` nằm cùng thư mục với GUI. Nếu chưa có file này:

1. Bấm **Mở trang tải về ↗** (trang Releases của CLIProxyAPI).
2. Tải `CLIProxyAPI_<phiên bản>_windows_amd64.zip`, giải nén.
3. Chép `cli-proxy-api.exe` vào thư mục mà trình hướng dẫn hiển thị.

Bản cài desktop (`CLIProxy-Setup-x.y.z.exe`) đã có sẵn file này nên bước 1 xanh ngay.

## Bước 2 — `config.yaml` sẵn sàng

Lần chạy đầu, GUI tự tạo `config.yaml` với:

- một **API key client** ngẫu nhiên;
- một **mật khẩu quản lý** ngẫu nhiên;
- thống kê usage được bật sẵn.

Bước này xanh khi file đọc được và đã có API key. Muốn đổi cổng, chiến lược xoay vòng hay API key, vào mục **Cấu hình**. Mỗi lần lưu, GUI chỉ sửa đúng các khoá cần đổi và luôn giữ lại bản sao lưu.

## Bước 3 — Thêm tài khoản đầu tiên

![Đăng nhập tài khoản ngay trong trình hướng dẫn](docs/img/wizard-3-account.png)

1. Chọn **Provider**: ChatGPT/Codex, Claude, Antigravity, Gemini/Google AI Ultra, GitHub Copilot, Kimi, xAI…
2. Chọn **cách đăng nhập**:
   - **Mở trình duyệt**: GUI tự mở trang đăng nhập.
   - **Lấy link**: copy link để mở ở trình duyệt hoặc hồ sơ trình duyệt khác.
   - **Mã thiết bị**: nhập mã trên trang của nhà cung cấp. Copilot chỉ hỗ trợ cách này.
3. Bấm **+ Đăng nhập** và hoàn tất trên trang của nhà cung cấp. Bước 3 tự chuyển xanh khi tài khoản xuất hiện.

Dùng API key (Gemini, OpenRouter, Claude API…) thay vì đăng nhập? Thêm ở mục **API key**. Cách này cũng được tính cho bước 3.

Có thể thêm nhiều tài khoản cho cùng một provider; proxy sẽ tự xoay vòng giữa chúng. Danh sách đầy đủ nằm ở mục **Tài khoản**:

![Mục Tài khoản](docs/img/accounts.png)

## Bước 4 — Bật proxy

Bấm **▶ Khởi động Proxy**. Hãy luôn bật proxy **từ GUI**: như vậy GUI mới đọc được số liệu usage và dùng được các thao tác quản lý (làm mới token, kiểm tra tài khoản, xem model…).

![Proxy đã chạy](docs/img/wizard-4-proxy.png)

Nếu báo lỗi cổng bị chiếm, đổi **Cổng Proxy** ở mục Cấu hình rồi bật lại.

## Bước 5 — Kết nối client

![Kết nối client 1 click](docs/img/wizard-5-client.png)

- **Codex CLI / Claude Code / Gemini CLI**: bấm nút tương ứng. GUI ghi cấu hình trỏ về proxy và sao lưu file cũ (`.bak-…`). Sau đó mở terminal mới.
- **Client khác** (Cursor, Cline, Continue, script…): dùng chuẩn OpenAI với
  - Base URL `http://127.0.0.1:<cổng>/v1`;
  - API key client. Nút Copy chép key thật; trên màn hình key luôn được che.

Mục **Kết nối client** trên thanh bên có đủ các nút này cùng trạng thái từng client:

![Mục Kết nối client](docs/img/clients.png)

## Bước 6 — Gửi request thử

![Request thử thành công](docs/img/wizard-6-test.png)

Bấm **Gửi request thử**. GUI gửi một request rất nhỏ ("Reply with exactly one word: OK") qua proxy:

- dùng API key client;
- dùng model đầu tiên proxy đang có.

GUI hiện model, độ trễ và số token đã tính (input / output / tổng). Nếu lỗi, thông báo nói rõ nguyên nhân: proxy chưa chạy, chưa có model nào, hoặc lỗi từ nhà cung cấp. API key không bao giờ xuất hiện trong kết quả hay nhật ký.

## Bước 7 — Xem usage

Mở **Tổng quan usage**. Trang này có:

- tổng token, request, tỉ lệ thành công, độ trễ;
- biểu đồ theo thời gian;
- xếp hạng theo provider / model / tài khoản;
- quota và cooldown của từng tài khoản;
- danh sách request gần đây và lỗi thường gặp.

Lọc theo provider và khoảng thời gian ở hàng nút phía trên. Dữ liệu được lưu 90 ngày ngay trên máy.

![Tổng quan usage](docs/img/usage-dark.png)

Khi chưa có dữ liệu, trang usage hiện lối tắt **Gửi request thử** để quay lại bước 6:

![Trang usage khi chưa có dữ liệu](docs/img/usage-empty.png)

Trang usage xem tốt trên điện thoại:

<img src="docs/img/usage-mobile.png" alt="Usage trên điện thoại" width="320" />

## Bước 8 — Đồng bộ cloud (tuỳ chọn)

Muốn xem usage từ điện thoại hoặc máy khác:

1. Deploy dashboard cloud chỉ-xem (có đăng nhập) theo [cloud/DEPLOY.md](cloud/DEPLOY.md).
2. Nhập URL và token vào mục **Đồng bộ cloud** rồi bấm Lưu.

Chỉ số liệu usage và trạng thái tài khoản (đã che) được gửi lên. Token OAuth, `config.yaml` và API key không bao giờ rời máy.

![Bước đồng bộ cloud](docs/img/wizard-8-cloud.png)

## Sau khi thiết lập

Trang điều khiển chia thành các mục trên thanh bên:

| Mục | Dùng để |
| --- | --- |
| Tổng quan | Trạng thái proxy, tiến độ thiết lập, hoạt động gần đây |
| Tài khoản | Đăng nhập, bật/tắt, làm mới, kiểm tra, xoá tài khoản OAuth; nhập Vertex |
| API key | Provider dùng API key (Gemini, Claude, Codex, Vertex, xAI, OpenAI-compatible…) |
| Kết nối client | Trỏ Codex CLI / Claude Code / Gemini CLI về proxy; endpoint cho client khác |
| Cấu hình | Cấu hình cơ bản, nâng cao, alias model và trình sửa `config.yaml` |
| Công cụ | Log proxy, log lỗi, model theo kênh, reset cooldown, plugin, phiên bản |
| Nhật ký | Hoạt động trực tiếp của GUI, proxy và đăng nhập |
| Đồng bộ cloud | Gửi usage lên dashboard cloud chỉ-xem |

Thanh trạng thái phía trên luôn hiện: proxy bật/tắt và cổng, số tài khoản theo trạng thái, token hôm nay, số client đã kết nối. Nút **Giao diện sáng/tối** nằm ở cuối thanh bên.

![Tổng quan (giao diện sáng)](docs/img/overview-light.png)

## Gặp sự cố?

- **Bước 1 không xanh**: kiểm tra tên file đúng là `cli-proxy-api.exe` và nằm đúng thư mục hiển thị.
- **Đăng nhập xong mà bước 3 chưa xanh**: đợi vài giây; nếu proxy đang tắt, GUI đọc thư mục `auths` mỗi 5 giây.
- **Request thử báo "chưa có model nào"**: tài khoản vừa thêm có thể chưa được proxy nạp. Bấm **↻ Khởi động lại** ở mục Tổng quan.
- **Trang usage báo không đọc được usage**: dừng proxy rồi bật lại từ GUI. GUI sẽ tự cấp mật khẩu quản lý cho phiên chạy.

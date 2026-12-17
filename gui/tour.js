// Interactive guided tour: highlights one part of the page at a time with a card that explains
// it ("Bước x/y", Trước / Tiếp / Bỏ qua, keys ← → Esc). Shared by the control page, the local
// usage page and the cloud dashboard. Start it with window.startTour().
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const page = document.body.dataset.page;
  const cloud = document.body.dataset.mode === "cloud";

  // ---------- Tours ----------
  // Step: { view?: control-page view to open, el?: selector, up?: ancestor selector or "parent" to
  // highlight instead, title, text (HTML, fixed strings only), optional?: skip when not visible }.
  const CONTROL = [
    { title: "Chào mừng đến CLIProxy 👋", text: "Tour này đi qua từng chức năng của bảng điều khiển. Bấm <b>Tiếp</b> (hoặc phím →) để sang bước sau, <b>Esc</b> để thoát bất cứ lúc nào." },
    { el: "#sidebar .nav", title: "Thanh điều hướng", text: "Mỗi mục là một nhóm chức năng: tài khoản, API key, kết nối client, cấu hình, công cụ, nhật ký và đồng bộ cloud. <b>Tổng quan usage</b> ở trên cùng mở trang thống kê token." },
    { view: "overview", el: "#statusStrip", title: "Tóm tắt trạng thái", text: "Proxy đang chạy hay tắt, số tài khoản, token hôm nay và số client đã kết nối. Bấm vào ô nào để tới đúng mục đó." },
    { view: "overview", el: "#btnStart", up: ".btn-row", title: "Bật / tắt proxy", text: "<b>▶ Khởi động Proxy</b> chạy file proxy <code>cli-proxy-api</code>; <b>Dừng</b> và <b>Khởi động lại</b> nằm bên cạnh. <b>Kiểm tra Models</b> liệt kê các model mà proxy đang phục vụ." },
    { view: "overview", el: "#cardQuick", title: "Bắt đầu nhanh", text: "Danh sách các bước thiết lập, tự chuyển sang ✓ khi bạn làm xong. Bấm một bước để mở hướng dẫn chi tiết của bước đó." },
    { view: "accounts", el: ".login-bar", title: "Thêm tài khoản AI", text: "Chọn <b>Provider</b> (Codex, Claude, Gemini, Antigravity…) và <b>cách đăng nhập</b>, rồi bấm <b>+ Đăng nhập</b>. Có thể dùng proxy riêng cho bước đăng nhập nếu mạng bị chặn." },
    { view: "accounts", el: "#cardAccounts", title: "Danh sách tài khoản", text: "Mọi tài khoản đã đăng nhập, của mọi provider. Với từng tài khoản bạn có thể bật/tắt, làm mới token, kiểm tra, xem model, quota hoặc xoá. Proxy tự xoay vòng giữa các tài khoản đang bật." },
    { view: "apikeys", el: "#cardApiKeys", title: "Provider dùng API key", text: "Thêm key của Gemini, Claude, Codex, Vertex, xAI hoặc một endpoint tương thích OpenAI. Key luôn được che khi hiển thị." },
    { view: "clients", el: '[data-view="clients"] .card', title: "Kết nối client (1 click)", text: "Trỏ Codex CLI, Claude Code hoặc Gemini CLI về proxy chỉ với một nút bấm. Bên dưới có API key và địa chỉ để tự cấu hình công cụ khác." },
    { view: "config", el: '[data-view="config"] .card', title: "Cấu hình", text: "Cổng, API key của client, cách xoay vòng tài khoản và proxy upstream. Phần nâng cao có alias model, loại trừ model và trình sửa <code>config.yaml</code> có sao lưu." },
    { view: "tools", el: "#cardTools", title: "Công cụ", text: "Xem log của proxy, log lỗi request, danh sách model, reset cooldown, plugin và kiểm tra phiên bản mới." },
    { view: "logs", el: '[data-view="logs"] .card', title: "Nhật ký trực tiếp", text: "Mọi việc GUI, proxy và các lần đăng nhập đang làm, cập nhật theo thời gian thực. Xem ở đây đầu tiên khi có lỗi." },
    { view: "cloud", el: "#cloudAccount", title: "Đồng bộ cloud", text: "Bấm <b>🔑 Đăng nhập để đồng bộ</b>, đăng nhập hoặc đăng ký (email hoặc Google) rồi bấm <b>Cho phép</b>: máy này nhận token riêng và bạn xem được usage từ điện thoại hay máy khác." },
    { view: "cloud", el: "#cloudRemote", up: ".field", title: "Điều khiển từ xa", text: "Tuỳ chọn, mặc định tắt. Khi bật, dashboard cloud có thể bật / tắt / khởi động lại proxy trên máy này sau khi bạn xác nhận lại mật khẩu." },
    { el: '.topbar a[href="/usage"]', title: "Xem usage", text: "Trang thống kê: token, request, độ trễ, chi tiết theo model, tài khoản và API key." },
    { el: "#themeBtn", title: "Giao diện sáng / tối", text: "Đổi giao diện bất cứ lúc nào; lựa chọn được ghi nhớ." },
    { title: "Xong rồi! 🎉", text: "Mở lại tour này bằng nút <b>Hướng dẫn</b> ở góc trên. Trình thiết lập từng bước nằm ở nút <b>Mở hướng dẫn</b> trong thẻ Bắt đầu nhanh; video hướng dẫn cấu hình và cài đặt ở mục <b>Video hướng dẫn</b> trên thanh bên.", action: ["▶ Xem video", () => window.openGuideVideo && window.openGuideVideo()] },
  ];

  const USAGE = [
    { title: cloud ? "Dashboard usage trên cloud 👋" : "Trang thống kê usage 👋", text: cloud ? "Đây là số liệu do máy tính của bạn gửi lên. Tour này giải thích từng phần; bấm <b>Tiếp</b> hoặc phím →, <b>Esc</b> để thoát." : "Mọi request đi qua proxy được thống kê ở đây. Tour này giải thích từng phần; bấm <b>Tiếp</b> hoặc phím →, <b>Esc</b> để thoát." },
    { el: ".filterbar", title: "Bộ lọc", text: "Chọn khoảng thời gian (1 giờ đến 90 ngày) và lọc theo provider. Mọi thẻ bên dưới cập nhật theo bộ lọc." },
    { el: "#startBanner", optional: true, title: "Chưa có dữ liệu", text: cloud ? "Cloud chưa nhận bản ghi nào. Trong app trên máy tính, mở mục Đồng bộ cloud và bấm <b>Đăng nhập để đồng bộ</b>." : "Gửi một request thử qua proxy để số liệu bắt đầu xuất hiện." },
    { el: "#remoteCard", optional: true, title: "Điều khiển từ xa", text: "Bật / tắt / khởi động lại proxy trên máy tính của bạn. Máy phải bật “Cho phép điều khiển từ xa”; nếu tài khoản có nhiều máy, chọn máy ở ô <b>Máy</b>. Bảng bên dưới ghi lại mọi lệnh." },
    { el: "#heroBig", up: ".card", title: "Tổng token", text: "Tổng token trong khoảng đã chọn, chia thành input mới, input lấy từ cache và output, kèm số liệu hôm nay và tỉ lệ cache." },
    { el: "#kpis", up: ".card", title: "Chỉ số request", text: "Số request, tỉ lệ thành công, độ trễ p50/p95 và thời gian chờ token đầu tiên." },
    { el: "#chart", up: ".card", title: "Biểu đồ theo thời gian", text: "Token hoặc request theo thời gian; đổi bằng nút <b>Token / Request</b> ở góc thẻ. Rê chuột lên cột để xem chi tiết." },
    { el: "#byProvider", up: ".card", title: "Phân tích theo nhóm", text: "Tỉ trọng token theo provider; các thẻ bên cạnh và bên dưới chia theo model, tài khoản, API key client và endpoint." },
    { el: "#byPlan", up: ".card", title: "Theo gói", text: "Token và request gộp theo gói đăng ký (Codex Plus, Pro, Claude Max…), kèm hạn mức còn lại thấp nhất trong mỗi gói." },
    { el: "#quota", up: ".card", title: "Hạn mức còn lại", text: "Mỗi tài khoản Codex / Claude còn bao nhiêu % trong cửa sổ 5 giờ và trong tuần, và khi nào được làm mới. Số liệu cập nhật sau mỗi request đi qua proxy." },
    { el: "#creds", up: ".card", title: "Tình trạng tài khoản", text: "Từng tài khoản AI: đang hoạt động, tạm nghỉ hay hết quota, cùng số lần thành công/lỗi." },
    { el: "#recent", up: ".card", title: "Request gần đây", text: "Từng request với model, tài khoản, token và độ trễ. Lọc theo model hoặc chỉ xem request lỗi." },
    { el: "#errors", up: ".card", title: "Lỗi thường gặp", text: "Các lỗi lặp lại nhiều nhất, giúp tìm nhanh tài khoản hay model đang có vấn đề." },
    { el: '.topbar a[href="/api/usage/export.csv"]', title: "Xuất CSV", text: "Tải toàn bộ bản ghi về file CSV để mở bằng Excel hoặc Google Sheets." },
    { el: '.nav-item[data-key="account"]', optional: true, title: "Tài khoản & máy tính", text: "Xem các máy đã liên kết, huỷ liên kết máy cũ hoặc xoá tài khoản." },
    { title: "Xong rồi! 🎉", text: "Mở lại tour bất cứ lúc nào bằng nút <b>Hướng dẫn</b> ở góc trên." },
  ];

  // ---------- Engine ----------
  let state = null;

  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  }

  function resolve(step) {
    if (!step.el) return null;
    let el = document.querySelector(step.el);
    if (el && step.up) el = step.up === "parent" ? el.parentElement : el.closest(step.up) || el;
    return visible(el) ? el : null;
  }

  function build() {
    const root = document.createElement("div");
    root.className = "tour";
    root.innerHTML = `<div class="tour-block"></div><div class="tour-hole"></div>
      <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle">
        <div class="tour-step" id="tourStep"></div>
        <h3 id="tourTitle"></h3>
        <div class="tour-text" id="tourText"></div>
        <div class="tour-dots" id="tourDots"></div>
        <div class="tour-actions">
          <button class="ghost sm" id="tourSkip">Bỏ qua</button>
          <span class="tour-spacer"></span>
          <button class="sm" id="tourExtra" hidden></button>
          <button class="sm" id="tourPrev">← Trước</button>
          <button class="primary sm" id="tourNext">Tiếp →</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    root.querySelector("#tourSkip").addEventListener("click", () => end());
    root.querySelector("#tourPrev").addEventListener("click", () => go(-1));
    root.querySelector("#tourNext").addEventListener("click", () => go(1));
    root.querySelector(".tour-block").addEventListener("click", () => root.querySelector("#tourNext").focus());
    return root;
  }

  function place() {
    if (!state) return;
    const { root, target } = state;
    const hole = root.querySelector(".tour-hole");
    const card = root.querySelector(".tour-card");
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mobile = vw < 640;
    card.classList.toggle("docked", mobile);
    if (!target) {
      hole.style.cssText = `left:${vw / 2}px;top:${vh / 2}px;width:0;height:0`;
      hole.classList.add("none");
      card.style.cssText = mobile ? "" : `left:${Math.max(12, (vw - card.offsetWidth) / 2)}px;top:${Math.max(12, (vh - card.offsetHeight) / 2)}px`;
      return;
    }
    hole.classList.remove("none");
    const pad = 6;
    const r = target.getBoundingClientRect();
    const top = Math.max(4, r.top - pad);
    const left = Math.max(4, r.left - pad);
    const width = Math.max(0, Math.min(vw - left - 4, r.width + pad * 2));
    const height = Math.max(0, Math.min(vh - top - 4, r.height + pad * 2));
    hole.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
    if (mobile) {
      card.style.cssText = "";
      return;
    }
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const gap = 14;
    let y;
    let x = Math.min(Math.max(12, left), vw - cw - 12);
    if (top + height + gap + ch <= vh - 12) y = top + height + gap; // below
    else if (top - gap - ch >= 12) y = top - gap - ch; // above
    else if (left + width + gap + cw <= vw - 12) {
      x = left + width + gap; // right
      y = Math.min(Math.max(12, top), vh - ch - 12);
    } else if (left - gap - cw >= 12) {
      x = left - gap - cw; // left
      y = Math.min(Math.max(12, top), vh - ch - 12);
    } else y = vh - ch - 12; // overlap at the bottom
    card.style.cssText = `left:${x}px;top:${y}px`;
  }

  async function show(i, dir) {
    const steps = state.steps;
    // Skip optional steps whose element is not on screen (in the travel direction).
    while (i >= 0 && i < steps.length) {
      const st = steps[i];
      if (st.view && page === "control" && location.hash.replace("#", "").split("-")[0] !== st.view) {
        location.hash = "#" + st.view;
        await sleep(120);
      }
      if (!st.optional || resolve(st)) break;
      i += dir || 1;
    }
    if (i < 0 || i >= steps.length) return end();
    state.i = i;
    const st = steps[i];
    const target = resolve(st);
    state.target = target;
    if (target) {
      const mobile = window.innerWidth < 640;
      const inSidebar = Boolean(target.closest && target.closest("#sidebar"));
      target.scrollIntoView({ block: mobile && !inSidebar ? "start" : "center", inline: "nearest", behavior: "instant" });
      if (mobile && !inSidebar) window.scrollBy(0, -64);
      await sleep(30);
    }
    const { root } = state;
    root.querySelector("#tourStep").textContent = `Bước ${i + 1}/${steps.length}`;
    root.querySelector("#tourTitle").textContent = st.title;
    root.querySelector("#tourText").innerHTML = st.text;
    root.querySelector("#tourDots").innerHTML = steps.map((_, k) => `<i class="${k === i ? "on" : k < i ? "done" : ""}"></i>`).join("");
    root.querySelector("#tourPrev").disabled = i === 0;
    const last = i === steps.length - 1;
    root.querySelector("#tourNext").textContent = last ? "Xong ✓" : "Tiếp →";
    const extra = root.querySelector("#tourExtra");
    extra.hidden = !st.action;
    if (st.action) {
      extra.textContent = st.action[0];
      extra.onclick = () => {
        end();
        st.action[1]();
      };
    }
    place();
    root.querySelector("#tourNext").focus({ preventScroll: true });
  }

  function go(delta) {
    if (!state) return;
    const next = state.i + delta;
    if (next >= state.steps.length) return end(true);
    if (next < 0) return;
    show(next, delta);
  }

  function onKey(e) {
    if (!state) return;
    if (e.key === "Escape") end();
    else if (e.key === "ArrowRight" || e.key === "Enter") {
      if (e.key === "Enter" && e.target.closest && e.target.closest(".tour-actions")) return; // let the focused button act
      e.preventDefault();
      go(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(-1);
    }
  }

  const onMove = () => place();

  function end(finished) {
    if (!state) return;
    const { root, startHash } = state;
    root.remove();
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onMove);
    window.removeEventListener("scroll", onMove, true);
    localStorage.setItem("tourSeen:" + tourKey(), finished ? "done" : "skipped");
    state = null;
    if (page === "control" && startHash !== undefined && location.hash !== startHash) location.hash = startHash || "#overview";
  }

  function tourKey() {
    return page === "control" ? "control" : cloud ? "usage-cloud" : "usage";
  }

  window.startTour = function () {
    if (state) end();
    if (typeof window.closeWizard === "function" && document.querySelector(".wizard:not([hidden]), #wizard:not([hidden])")) {
      try {
        window.closeWizard();
      } catch {
        // the wizard may already be closed
      }
    }
    const steps = page === "control" ? CONTROL : USAGE;
    state = { steps, i: 0, root: build(), target: null, startHash: location.hash };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    show(0, 1);
  };

  // New cloud users get the tour once, after the dashboard has rendered.
  if (cloud && page === "usage" && !localStorage.getItem("tourSeen:usage-cloud")) {
    window.addEventListener("load", () => setTimeout(() => !state && window.startTour(), 1200));
  }
})();

// Shared app shell: sidebar navigation, theme toggle and status card.
(function () {
  const fromUrl = new URLSearchParams(location.search).get("theme");
  if (fromUrl === "light" || fromUrl === "dark") localStorage.setItem("theme", fromUrl);
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;

  const svg = (d, w = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const icons = {
    logo: svg('<path d="M6 19V13M12 19V8M18 19V4"/>', 2.4),
    usage: svg('<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>'),
    control: svg('<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>'),
    home: svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>'),
    users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>'),
    key: svg('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16 7l3 3M14 9l2 2"/>'),
    plug: svg('<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>'),
    sliders: svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
    wrench: svg('<path d="M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l8-8z" transform="scale(.9) translate(1.3 1.3)"/>'),
    list: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
    cloud: svg('<path d="M7 18a5 5 0 1 1 1.2-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18z"/>'),
    play: svg('<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z"/>'),
    book: svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>'),
    sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    moon: svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
    user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
    logout: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>'),
    check: svg('<path d="M20 6L9 17l-5-5"/>', 2.4),
    send: svg('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>'),
  };
  window.ICONS = icons;

  // Sections of the control page (index.html), addressed by URL hash.
  const VIEWS = [
    ["overview", "home", "Tổng quan"],
    ["accounts", "users", "Tài khoản"],
    ["apikeys", "key", "API key"],
    ["clients", "plug", "Kết nối client"],
    ["config", "sliders", "Cấu hình"],
    ["tools", "wrench", "Công cụ"],
    ["logs", "list", "Nhật ký"],
    ["cloud", "cloud", "Đồng bộ cloud"],
  ];
  window.SHELL_VIEWS = VIEWS;

  function currentView() {
    const h = location.hash.replace("#", "").split("-")[0];
    return VIEWS.some((v) => v[0] === h) ? h : "overview";
  }

  function markActive() {
    const page = document.body.dataset.page;
    const view = currentView();
    document.querySelectorAll(".nav-item[data-key]").forEach((a) => {
      const key = a.dataset.key;
      const on = page === "control" ? key === "view:" + view : key === page;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function render() {
    const aside = document.getElementById("sidebar");
    if (!aside) return;
    const page = document.body.dataset.page;
    // Cloud mode (read-only remote dashboard): no control page links, logout button instead.
    const cloud = document.body.dataset.mode === "cloud";
    const item = (href, key, icon, label, extra = "") =>
      `<a class="nav-item" data-key="${key}" href="${href}">${icons[icon]}<span>${label}</span>${extra}</a>`;
    const onControl = page === "control";
    aside.className = "sidebar";
    aside.setAttribute("aria-label", "Điều hướng");
    aside.innerHTML = `
      <div class="brand"><div class="brand-logo">${icons.logo}</div><div><b>CLIProxy</b><span>${cloud ? esc(document.body.dataset.user || "Theo dõi từ xa") : "Gateway đa provider"}</span></div></div>
      <nav class="nav">
        <div class="nav-label">Theo dõi</div>
        ${item("/usage", "usage", "usage", "Tổng quan usage")}
        ${cloud ? item("/account", "account", "user", "Tài khoản & máy tính") : ""}
        ${cloud ? "" : `<div class="nav-label">Điều khiển</div>
        ${VIEWS.map(([id, icon, label]) => item((onControl ? "" : "/") + "#" + id, "view:" + id, icon, label)).join("")}
        <div class="nav-label">Hỗ trợ</div>
        ${item(onControl ? "#guide" : "/#guide", "guide", "book", "Hướng dẫn")}
        ${item(onControl ? "#video" : "/#video", "video", "play", "Video hướng dẫn")}`}
      </nav>
      <div class="sidebar-foot">
        <div class="status-card"><div class="line"><span class="dot" id="shellDot"></span><span id="shellLine">Đang kết nối…</span></div><div class="sub" id="shellSub"></div></div>
        <button class="ghost" id="themeBtn" title="Đổi giao diện sáng/tối"></button>
        ${cloud ? `<form method="post" action="/logout" class="logout-form"><button class="ghost" type="submit" title="Đăng xuất khỏi dashboard">${icons.logout}<span>Đăng xuất</span></button></form>` : ""}
      </div>`;
    const btn = document.getElementById("themeBtn");
    const paint = () => {
      const light = document.documentElement.dataset.theme === "light";
      btn.innerHTML = (light ? icons.moon : icons.sun) + `<span>${light ? "Giao diện tối" : "Giao diện sáng"}</span>`;
    };
    btn.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      localStorage.setItem("theme", next);
      paint();
      window.dispatchEvent(new Event("themechange"));
    });
    paint();
    markActive();
    window.addEventListener("hashchange", markActive);
  }

  // state: "ok" | "err" | "warn" | ""
  window.setShellStatus = function (state, line, sub) {
    const dot = document.getElementById("shellDot");
    if (!dot) return;
    dot.className = "dot" + (state ? " " + state : "");
    document.getElementById("shellLine").textContent = line;
    document.getElementById("shellSub").textContent = sub || "";
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();

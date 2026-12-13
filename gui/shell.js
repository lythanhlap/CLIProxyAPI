// Shared app shell: sidebar navigation, theme toggle and status card.
(function () {
  const fromUrl = new URLSearchParams(location.search).get("theme");
  if (fromUrl === "light" || fromUrl === "dark") localStorage.setItem("theme", fromUrl);
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;

  const icons = {
    logo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 19V13M12 19V8M18 19V4"/></svg>',
    usage: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/></svg>',
    control: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
  };
  window.ICONS = icons;

  function render() {
    const aside = document.getElementById("sidebar");
    if (!aside) return;
    const page = document.body.dataset.page;
    // Cloud mode (read-only remote dashboard): no control page link, logout button instead.
    const cloud = document.body.dataset.mode === "cloud";
    const item = (href, key, icon, label) =>
      `<a class="nav-item${page === key ? " active" : ""}" href="${href}">${icons[icon]}<span>${label}</span></a>`;
    aside.className = "sidebar";
    aside.innerHTML = `
      <div class="brand"><div class="brand-logo">${icons.logo}</div><div><b>CLIProxy</b><span>${cloud ? "Theo dõi từ xa (chỉ xem)" : "Codex &amp; ChatGPT gateway"}</span></div></div>
      <div class="nav-label">Theo dõi</div>
      ${item("/usage", "usage", "usage", "Tổng quan usage")}
      ${cloud ? "" : `<div class="nav-label">Quản lý</div>
      ${item("/", "control", "control", "Điều khiển proxy")}`}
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

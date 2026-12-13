// Server-rendered account pages (login, sign-up, device link consent, account) for the cloud
// dashboard. They are injected into the login.html shell and use no scripts, so the strict CSP
// needs no nonce. Every dynamic value goes through esc().

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const BRAND = `<div class="brand">
      <div class="brand-logo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 19V13M12 19V8M18 19V4"/></svg></div>
      <div><b>CLIProxy</b><span>Bảng theo dõi usage từ xa</span></div>
    </div>`;

const GOOGLE_ICON = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C1 16.6 0 20.2 0 24s1 7.4 2.6 10.8l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-10l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/></svg>`;

function msgBox(message, ok = false) {
  return `<div class="msg${ok ? " ok" : ""}" role="alert">${esc(message)}</div>`;
}

function nextField(next) {
  return next ? `<input type="hidden" name="next" value="${esc(next)}" />` : "";
}

function googleBlock(google, next, label) {
  if (!google) return "";
  const href = "/auth/google" + (next ? `?next=${encodeURIComponent(next)}` : "");
  return `<a class="google" href="${esc(href)}">${GOOGLE_ICON}<span>${esc(label)}</span></a>
    <div class="divider">hoặc</div>`;
}

export function loginCard({ message = "", next = "", google = false, signup = false, adminOnly = false }) {
  const signupLink = signup
    ? `<span>Chưa có tài khoản? <a class="back-link" href="/signup${next ? `?next=${encodeURIComponent(next)}` : ""}">Đăng ký</a></span>`
    : "";
  return {
    title: "CLIProxy — Đăng nhập",
    card: `<form class="card login" method="post" action="/login" autocomplete="on">
    ${BRAND}
    <div>
      <h1>Đăng nhập</h1>
      <p>Xem usage và trạng thái proxy của bạn từ mọi thiết bị.</p>
    </div>
    ${msgBox(message)}
    ${googleBlock(google, next, "Đăng nhập bằng Google")}
    <div class="field">
      <label for="username">${adminOnly ? "Tên đăng nhập" : "Email"}</label>
      <input type="text" id="username" name="username" autocomplete="username" required maxlength="254" autofocus />
    </div>
    <div class="field">
      <label for="password">Mật khẩu</label>
      <input type="password" id="password" name="password" autocomplete="current-password" required maxlength="256" />
    </div>
    ${nextField(next)}
    <button class="primary" type="submit">Đăng nhập</button>
    <div class="foot">
      ${signupLink}
      <span>Phiên đăng nhập có hiệu lực 7 ngày.</span>
      <a class="back-link" href="/">&larr; Quay về trang giới thiệu</a>
    </div>
  </form>`,
  };
}

export function signupCard({ message = "", next = "", google = false, email = "", name = "" }) {
  return {
    title: "CLIProxy — Đăng ký",
    card: `<form class="card login" method="post" action="/signup" autocomplete="on">
    ${BRAND}
    <div>
      <h1>Tạo tài khoản</h1>
      <p>Miễn phí. Mỗi tài khoản chỉ thấy dữ liệu của chính mình.</p>
    </div>
    ${msgBox(message)}
    ${googleBlock(google, next, "Đăng ký bằng Google")}
    <div class="field">
      <label for="email">Email</label>
      <input type="email" id="email" name="email" autocomplete="email" required maxlength="254" value="${esc(email)}" autofocus />
    </div>
    <div class="field">
      <label for="name">Tên hiển thị <span class="hint">(tuỳ chọn)</span></label>
      <input type="text" id="name" name="name" autocomplete="name" maxlength="64" value="${esc(name)}" />
    </div>
    <div class="field">
      <label for="password">Mật khẩu <span class="hint">(ít nhất 8 ký tự)</span></label>
      <input type="password" id="password" name="password" autocomplete="new-password" required minlength="8" maxlength="256" />
    </div>
    <div class="field">
      <label for="password2">Nhập lại mật khẩu</label>
      <input type="password" id="password2" name="password2" autocomplete="new-password" required minlength="8" maxlength="256" />
    </div>
    ${nextField(next)}
    <button class="primary" type="submit">Tạo tài khoản</button>
    <div class="foot">
      <span>Đã có tài khoản? <a class="back-link" href="/login${next ? `?next=${encodeURIComponent(next)}` : ""}">Đăng nhập</a></span>
      <span>Chỉ số liệu usage được gửi lên; token OAuth, config và nội dung prompt luôn ở lại máy bạn.</span>
    </div>
  </form>`,
  };
}

// Consent page shown when the local app asks to be linked to the signed-in account.
export function linkCard({ user, deviceName, fields, message = "" }) {
  const hidden = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}" />`)
    .join("\n    ");
  return {
    title: "CLIProxy — Liên kết máy tính",
    card: `<form class="card login" method="post" action="/link">
    ${BRAND}
    <div>
      <h1>Liên kết máy tính</h1>
      <p>Ứng dụng CLIProxy trên máy <b>${esc(deviceName || "không tên")}</b> muốn đồng bộ usage vào tài khoản <b>${esc(user.label)}</b>.</p>
    </div>
    ${msgBox(message)}
    <dl class="kv">
      <dt>Máy gửi được</dt><dd>số liệu usage, danh sách tài khoản AI (email, trạng thái), API key đã che</dd>
      <dt>Không gửi</dt><dd>token OAuth, config.yaml, API key đầy đủ, nội dung prompt</dd>
    </dl>
    <p class="hint">Chỉ bấm "Cho phép" nếu chính bạn vừa bấm "Đăng nhập để đồng bộ" trong ứng dụng. Bạn có thể huỷ liên kết bất cứ lúc nào ở trang Tài khoản.</p>
    ${hidden}
    <div class="row">
      <button class="secondary" type="submit" name="decision" value="deny">Từ chối</button>
      <button class="primary" type="submit" name="decision" value="allow">Cho phép</button>
    </div>
  </form>`,
  };
}

export function messageCard({ title, heading, message, ok = false, links = [] }) {
  return {
    title,
    card: `<div class="card login">
    ${BRAND}
    <div><h1>${esc(heading)}</h1></div>
    ${msgBox(message, ok)}
    <div class="foot">${links.map(([href, label]) => `<a class="back-link" href="${esc(href)}">${esc(label)}</a>`).join("")}</div>
  </div>`,
  };
}

function fmtTime(ts) {
  if (!ts) return "chưa";
  return new Date(ts).toLocaleString("vi-VN", { hour12: false, timeZone: "Asia/Ho_Chi_Minh" });
}

export function accountCard({ user, devices, message = "", ok = false, canDelete = true }) {
  const list = devices.length
    ? `<ul class="devices">${devices
        .map(
          (d) => `<li><div><b>${esc(d.name || "Máy không tên")}</b><small>Liên kết ${esc(fmtTime(d.createdAt))} · lần cuối gửi dữ liệu: ${esc(fmtTime(d.lastSeenAt))}</small></div>
        ${
          d.removable === false
            ? `<small>cấu hình bằng SYNC_TOKEN</small>`
            : `<form method="post" action="/account/devices/${esc(d.id)}/delete"><button type="submit" title="Máy này sẽ không gửi dữ liệu được nữa">Huỷ liên kết</button></form>`
        }</li>`
        )
        .join("")}</ul>`
    : `<p class="hint">Chưa có máy nào. Trong ứng dụng CLIProxy trên máy tính, mở mục <b>Đồng bộ cloud</b> và bấm <b>Đăng nhập để đồng bộ</b>.</p>`;
  const deleteBlock = canDelete
    ? `<details>
      <summary>Xoá tài khoản</summary>
      <form method="post" action="/account/delete" class="field">
        <p class="hint">Xoá vĩnh viễn tài khoản, mọi máy đã liên kết và toàn bộ số liệu usage trên cloud. Dữ liệu trên máy tính của bạn không bị ảnh hưởng.</p>
        <label for="confirm">Gõ email <b>${esc(user.email)}</b> để xác nhận</label>
        <input type="text" id="confirm" name="confirm" autocomplete="off" required maxlength="254" />
        ${user.hasPassword ? `<label for="delpw">Mật khẩu</label>
        <input type="password" id="delpw" name="password" autocomplete="current-password" required maxlength="256" />` : `<p class="hint">Tài khoản Google: cần đăng nhập lại trong 15 phút gần nhất.</p>`}
        <button class="danger" type="submit">Xoá tài khoản vĩnh viễn</button>
      </form>
    </details>`
    : "";
  return {
    title: "CLIProxy — Tài khoản",
    card: `<div class="card login wide">
    ${BRAND}
    <div><h1>Tài khoản</h1></div>
    ${msgBox(message, ok)}
    <dl class="kv">
      <dt>Tài khoản</dt><dd>${esc(user.label)}</dd>
      ${user.email ? `<dt>Email</dt><dd>${esc(user.email)}</dd>` : ""}
      <dt>Đăng nhập bằng</dt><dd>${esc([user.hasPassword ? "mật khẩu" : "", user.googleSub ? "Google" : ""].filter(Boolean).join(", ") || "—")}</dd>
    </dl>
    <h2 class="section-title">Máy tính đã liên kết</h2>
    ${list}
    ${deleteBlock}
    <div class="row">
      <a class="back-link" href="/usage">&larr; Về dashboard</a>
      <form method="post" action="/logout" style="text-align:right"><button class="secondary small" type="submit">Đăng xuất</button></form>
    </div>
  </div>`,
  };
}

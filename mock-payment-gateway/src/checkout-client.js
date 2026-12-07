// Keep browser code as source text: Worker bundling must not inject runtime helpers into it.
export default String.raw`function checkoutClient(data) {
  const $ = id => document.getElementById(id);
  let offset = Date.parse(data.serverTime) - Date.now();
  let submitted = false;
  let busy = false;
  let terminal = false;
  let pollTimer;
  let parentSource = null;
  let parentNonce = null;
  let returnTimer;
  let returning = false;
  function allowedReturn(value, sourceOrigin) {
    try {
      const url = new URL(value);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        && ["http:", "https:"].includes(url.protocol);
      const configured = ["http:", "https:"].includes(url.protocol) && data.returnOrigins.includes(url.origin);
      if ((!local && !configured) || url.username || url.password || url.search || url.hash
        || !/^\/bookings\/[A-Za-z0-9_-]+$/.test(url.pathname) || (sourceOrigin && url.origin !== sourceOrigin)) return null;
      return url.href;
    } catch { return null; }
  }
  let returnTarget = allowedReturn(new URLSearchParams(window.location.hash.slice(1)).get("mediCineReturn"));
  function returnLabel() {
    $("return-to-booking").textContent = returnTarget ? "Quay lại Medi-Cine để xem vé"
      : data.mobile ? "Hoàn tất và đóng trang" : "Quay lại tab Medi-Cine";
  }
  function returnFallback() {
    if (returnTarget) window.location.replace(returnTarget);
    else {
      $("return-notice").hidden = false;
      $("return-notice").textContent = data.mobile
        ? "Bạn có thể đóng tab này và xem vé trên tab Medi-Cine ở máy tính."
        : "Bạn có thể đóng tab này và quay lại tab Medi-Cine ban đầu để xem trạng thái đơn và vé.";
      returning = false;
      $("return-to-booking").disabled = false;
    }
  }
  function closeCheckout() {
    try { window.close(); } catch { /* Fall back when the browser refuses programmatic closure. */ }
    // Browsers may refuse to close a tab opened manually (including a scanned QR).
    returnTimer = window.setTimeout(returnFallback, 400);
  }
  window.addEventListener("message", event => {
    const message = event.data;
    if (message?.type === "MEDI_CINE_CHECKOUT_CONTEXT") {
      const target = allowedReturn(message.returnUrl, event.origin);
      if (!target || !event.source || typeof message.nonce !== "string" || message.nonce.length < 16 || message.nonce.length > 128
        || (returnTarget && target !== returnTarget) || (parentSource && event.source !== parentSource)) return;
      returnTarget = target;
      parentSource = event.source;
      parentNonce = message.nonce;
      returnLabel();
    } else if (message?.type === "MEDI_CINE_CHECKOUT_RETURN_ACK" && returning
      && event.source === parentSource && event.origin === new URL(returnTarget).origin && message.nonce === parentNonce) {
      window.clearTimeout(returnTimer);
      closeCheckout();
    }
  });
  const statusUrl = "/checkout/status?" + new URLSearchParams(data.session);
  const expired = () => Date.now() + offset >= Date.parse(data.expiresAt);
  const showError = text => { $("request-error").textContent = text; $("request-error").hidden = !text; };
  function result(title, detail, symbol = "…", kind = "pending") {
    $("checkout-content").hidden = true;
    $("result-panel").hidden = false;
    $("result-title").textContent = title;
    $("result-detail").textContent = detail;
    $("result-symbol").textContent = symbol;
    $("result-symbol").className = "result-symbol " + kind;
    $("live-status").textContent = title;
  }
  function updateClock() {
    const seconds = Math.max(0, Math.ceil((Date.parse(data.expiresAt) - Date.now() - offset) / 1000));
    $("countdown").textContent = Math.floor(seconds / 60).toString().padStart(2, "0") + ":" + (seconds % 60).toString().padStart(2, "0");
    $("countdown").classList.toggle("urgent", seconds <= 60);
    if ($("phone-countdown")) $("phone-countdown").textContent = $("countdown").textContent;
    if (!seconds && !submitted && !terminal) result("Phiên thanh toán đã hết hạn", "Bạn không thể bắt đầu thanh toán mới. Quay lại Medi-Cine để kiểm tra đơn.", "!", "failure");
  }
  async function readStatus() {
    const response = await fetch(statusUrl, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("status");
    const state = await response.json();
    offset = Date.parse(state.serverTime) - Date.now();
    submitted = state.submitted || state.statusCode !== "01";
    if (state.statusCode === "00") {
      result(state.acknowledged ? "Đã gửi kết quả đến Medi-Cine" : "Gateway đã ghi nhận thanh toán",
        state.acknowledged ? "Medi-Cine đã tiếp nhận kết quả mô phỏng. Quay lại trang đặt vé để xem trạng thái đơn."
          : "Đang chờ Medi-Cine tiếp nhận kết quả. Nếu kết nối gián đoạn, giao dịch vẫn được lưu để đối soát.", "✓", "success");
      terminal = state.acknowledged;
    } else if (state.statusCode === "02") {
      result("Thanh toán không thành công", "Giao dịch mô phỏng bị từ chối. Quay lại Medi-Cine để kiểm tra trạng thái đơn.", "×", "failure");
      terminal = state.acknowledged;
    } else if (submitted) {
      result(expired() ? "Đã hết thời hạn thanh toán" : "Đang xử lý giao dịch", expired()
        ? "Chưa có kết quả xác nhận. Quay lại Medi-Cine để kiểm tra đơn; kết quả đến muộn được xử lý theo quy định đối soát."
        : "Yêu cầu đã được ghi nhận. Vui lòng chờ kết quả, không cần thanh toán lại.");
    }
    updateClock();
    showError("");
  }
  async function poll() {
    window.clearTimeout(pollTimer);
    try { await readStatus(); }
    catch { showError("Chưa tải được trạng thái. Hệ thống sẽ thử lại; không cần tạo giao dịch mới."); }
    if (!terminal) pollTimer = window.setTimeout(poll, 3000);
  }
  async function confirm() {
    if (busy || submitted || terminal) return;
    if (expired()) { updateClock(); return; }
    const scenario = $("scenario").value;
    const delay = scenario === "delay" ? Number($("delay").value) : 0;
    const invalidDelay = scenario === "delay" && (!Number.isInteger(delay) || delay < 1 || delay > 86400);
    $("delay-error").hidden = !invalidDelay;
    $("delay").setAttribute("aria-invalid", String(invalidDelay));
    if (invalidDelay) {
      $("delay-error").textContent = "Nhập số giây nguyên từ 1 đến 86.400.";
      $("delay").focus();
      return;
    }
    busy = true;
    const button = $("phone-pay");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    showError("");
    try {
      const response = await fetch("/checkout/confirm?" + new URLSearchParams({ scenario, delaySeconds: delay }), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data.session), signal: AbortSignal.timeout(15000),
      });
      if (response.status === 410) { updateClock(); return; }
      if (!response.ok) throw new Error("confirm");
      submitted = true;
      result("Đang xử lý giao dịch", "Yêu cầu đã được ghi nhận. Vui lòng chờ kết quả, không cần thanh toán lại.");
      $("result-panel").focus();
      void poll();
    } catch {
      // A lost response may still mean acceptance. Re-read the same durable submission.
      try { await readStatus(); } catch { /* The notice below covers both network failures. */ }
      showError("Chưa xác định được kết quả gửi. Hãy kiểm tra lại trạng thái; thử lại vẫn dùng cùng giao dịch.");
    } finally { busy = false; button.disabled = false; button.removeAttribute("aria-busy"); }
  }
  returnLabel();
  $("return-to-booking").onclick = () => {
    if (returning) return;
    returning = true;
    $("return-to-booking").disabled = true;
    if (parentSource && returnTarget) {
      try {
        parentSource.focus();
        parentSource.postMessage({ type: "MEDI_CINE_CHECKOUT_RETURN", nonce: parentNonce }, new URL(returnTarget).origin);
        returnTimer = window.setTimeout(returnFallback, 1500);
      } catch { returnFallback(); }
    } else if (returnTarget) returnFallback();
    else closeCheckout();
  };
  if (data.mobile) {
    const timer = document.createElement("p");
    timer.className = "phone-timer caption muted";
    timer.append("Thời gian còn lại ");
    const value = document.createElement("strong");
    value.id = "phone-countdown";
    value.setAttribute("role", "timer");
    timer.append(value);
    document.querySelector(".phone-order").append(timer);
    const descriptions = {
      success: "Ghi nhận thành công và gửi kết quả tới Medi-Cine.",
      fail: "Từ chối thanh toán. Backend không cấp vé từ kết quả này.",
      timeout: "Không gửi kết quả; đơn tiếp tục chờ rồi hết hạn nếu chưa được xác nhận.",
      delay: "Chờ số giây đã chọn rồi báo thành công. Nếu đơn hết hạn trước đó, kết quả được đối soát.",
      late: "Xác nhận trước khi phiên hết hạn; gateway sẽ báo thành công sau hạn 5 giây. Đơn hết hạn không được mở lại để cấp vé.",
      duplicate: "Gửi hai callback thành công giống nhau để kiểm tra chống xử lý trùng.",
      conflict: "Gửi thành công rồi thất bại để kiểm tra lưu bằng chứng và đối soát; vé đã cấp không bị hủy bởi callback sau.",
    };
    $("scenario").onchange = () => {
      $("scenario-description").textContent = descriptions[$("scenario").value];
      $("delay-field").hidden = $("scenario").value !== "delay";
      $("delay-error").hidden = true;
      $("delay").removeAttribute("aria-invalid");
    };
    $("delay").oninput = () => {
      $("delay-error").hidden = true;
      $("delay").removeAttribute("aria-invalid");
    };
    $("phone-pay").onclick = () => { void confirm(); };
  }
  updateClock();
  const clock = window.setInterval(updateClock, 1000);
  void poll();
  window.addEventListener("pagehide", () => { window.clearInterval(clock); window.clearTimeout(pollTimer); window.clearTimeout(returnTimer); });
  window.addEventListener("pageshow", event => { if (event.persisted) window.location.reload(); });
}
`;

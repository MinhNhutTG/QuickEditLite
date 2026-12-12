// Plans from QuickPrompt. Its "Dựng trên web" button opens this page as …/#site=<its address>&token=<token>; with
// that token (one plan, a working day) the page reads the plan, downloads its two clips and voice-over straight
// from QuickPrompt (/api/quickedit, which lets this site in by CORS), and later sends the finished video into the
// plan's "Video thành phẩm" slot: QuickPrompt opens a Google Drive upload session and the bytes go to Google.

const KEY = "qe-plan";

// The site must be https, or plain http on this computer (QuickPrompt run locally).
function checkSite(site) {
  const u = new URL(site);
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  if (!(u.protocol === "https:" || (u.protocol === "http:" && local))) throw new Error("Địa chỉ QuickPrompt không hợp lệ.");
  return u.origin;
}

// The plan this tab works on: from the address (then taken out of it, so the token is not left in the history or a
// copied link), or from this tab's earlier visit. null when there is none.
export function takeHandoff() {
  const h = new URLSearchParams(window.location.hash.slice(1));
  if (h.get("token") && h.get("site")) {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    try {
      const where = { site: checkSite(h.get("site")), token: h.get("token") };
      sessionStorage.setItem(KEY, JSON.stringify(where));
      return where;
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(sessionStorage.getItem(KEY)) || null;
  } catch {
    return null;
  }
}

export const forgetHandoff = () => sessionStorage.removeItem(KEY);

async function call({ site, token }, method, route, body) {
  let res;
  try {
    res = await fetch(`${site}/api/quickedit${route}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-Requested-With": "fetch", ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error(`Không kết nối được ${new URL(site).host}. Kiểm tra mạng; nếu vẫn lỗi, máy chủ QuickPrompt chưa cho phép trang này (biến QUICKEDIT_WEB_URL).`);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || (res.status >= 502 ? "Máy chủ QuickPrompt đang khởi động, chờ khoảng 1 phút rồi thử lại." : `QuickPrompt báo lỗi (mã ${res.status}).`));
  }
  return res;
}

// Reads the plan and downloads its clips (and voice-over mp3 if it has one) as Files.
// onProgress(0..1). Returns { plan, clips: [File, File], voice: File | null }.
export async function fetchPlan(where, onProgress = () => {}) {
  const plan = await (await call(where, "GET", "/plan")).json();
  if (!plan.files.clip1 || !plan.files.clip2) throw new Error("Kế hoạch chưa đủ 2 video.");
  const slots = ["clip1", "clip2", "audio"].filter((s) => plan.files[s]);
  const total = slots.reduce((n, s) => n + (plan.files[s].size || 0), 0) || 1;
  let got = 0;
  const files = {};
  for (const slot of slots) {
    const { name } = plan.files[slot];
    const res = await call(where, "GET", `/files/${slot}`);
    const reader = res.body.getReader();
    const parts = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        onProgress(Math.min(1, got / total));
      }
    } catch (e) {
      throw new Error(`Tải ${name} bị ngắt giữa chừng (${e.message}). Thử lại.`);
    }
    const type = res.headers.get("content-type") || (slot === "audio" ? "audio/mpeg" : "video/mp4");
    files[slot] = new File(parts, name, { type });
  }
  return { plan, clips: [files.clip1, files.clip2], voice: files.audio || null };
}

// PUTs blob to a Google resumable upload session; resolves with Google's answer (the new file's { id, ... }).
function putBlob(url, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", blob.type || "video/mp4");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status !== 200 && xhr.status !== 201) return reject(new Error(`Google Drive không nhận file (mã ${xhr.status}).`));
      try {
        resolve(JSON.parse(xhr.responseText));
      } catch {
        reject(new Error("Google Drive trả lời không đúng sau khi tải lên."));
      }
    };
    xhr.onerror = () => reject(new Error("Mất kết nối khi tải file lên Google Drive."));
    xhr.send(blob);
  });
}

// Sends the finished video (an mp4 Blob) into the plan's "Video thành phẩm". onProgress(0..1). Returns the plan.
export async function sendFinal(where, blob, onProgress = () => {}) {
  const { uploadUrl } = await (await call(where, "POST", "/uploads", { slot: "final", size: blob.size })).json();
  const google = await putBlob(uploadUrl, blob, onProgress);
  const { item } = await (await call(where, "POST", "/files", { slot: "final", fileId: google.id })).json();
  return item;
}

// The plan's page on QuickPrompt.
export const planPage = ({ site }, id) => new URL(`/plans/${encodeURIComponent(id)}`, site).href;

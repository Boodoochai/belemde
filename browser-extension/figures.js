const figureHosts = new Set([
  "codeforces.com", "www.codeforces.com", "espresso.codeforces.com",
  "sta.codeforces.com", "assets.codeforces.com", "upload.wikimedia.org",
  "atcoder.jp", "img.atcoder.jp",
]);
const sourceLimit = 8 * 1024 * 1024;
const rasterLimit = 700 * 1024;
const nativeRaster = /^image\/(png|jpeg|gif|webp)$/;

function rasterType(bytes) {
  const chars = (from, to) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes[0] === 137 && chars(1, 4) === "PNG") return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (chars(0, 4) === "GIF8") return "image/gif";
  if (chars(0, 4) === "RIFF" && chars(8, 12) === "WEBP") return "image/webp";
}

async function compactRaster(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width * bitmap.height > 40_000_000) return null;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return null;
    for (const edge of [1600, 1200, 800]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const result = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.88));
      if (result && nativeRaster.test(result.type) && result.size <= rasterLimit) return result;
    }
    return null;
  } finally { bitmap.close(); }
}

async function figure(url, signal) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !figureHosts.has(parsed.hostname) || parsed.port || parsed.username || parsed.password)
    return null;
  try {
    const deadline = AbortSignal.timeout(6500);
    const response = await fetch(url, { credentials: "omit", redirect: "error",
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline });
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!response.ok || !response.body || Number(response.headers.get("content-length")) > sourceLimit) return null;
    if (mime && !nativeRaster.test(mime) && !["application/octet-stream", "image/avif", "image/bmp"].includes(mime)) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > sourceLimit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(await new Blob(chunks).slice(0, 16).arrayBuffer());
    const type = rasterType(bytes) ?? (["image/avif", "image/bmp"].includes(mime) ? mime : undefined);
    if (!type) return null;
    const blob = new Blob(chunks, { type });
    const asset = nativeRaster.test(type) && size <= rasterLimit ? blob : await compactRaster(blob);
    if (!asset) return null;
    const data = await new Promise((resolve, reject) => {
      const file = new FileReader();
      file.onload = () => resolve(file.result);
      file.onerror = reject;
      file.readAsDataURL(asset);
    });
    return { url, data };
  } catch {
    return null;
  }
}

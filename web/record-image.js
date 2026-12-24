// Keep the original photo in memory; the API transports only a bounded JPEG.
export const DEFAULT_IMAGE_BUDGET = 650_000;
export const SMALL_REQUEST_BUDGET = 110_000;
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;

async function decodePhoto(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch { /* Some WebViews cannot decode with createImageBitmap; use the image decoder. */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('无法读取这张照片，请重新选择'));
      img.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}

export async function compressRecordImage(file, maxDataUrl = DEFAULT_IMAGE_BUDGET) {
  if (maxDataUrl < 10_000) throw new Error('文字内容过大，请缩短后重试');
  const photo = await decodePhoto(file);
  try {
    if (!photo.width || !photo.height) throw new Error('无效图片');
    const limit = 1200; // The backend stores a maximum 1200 px image anyway.
    let scale = Math.min(1, limit / Math.max(photo.width, photo.height));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前设备无法处理图片');
    for (let round = 0; round < 9; round++) {
      canvas.width = Math.max(1, Math.round(photo.width * scale));
      canvas.height = Math.max(1, Math.round(photo.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(photo.source, 0, 0, canvas.width, canvas.height);
      for (const quality of [.87, .76, .65, .54, .43, .34]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.startsWith('data:image/jpeg;base64,') && data.length <= maxDataUrl) return data;
      }
      scale *= .78;
    }
    throw new Error('照片无法压缩到上传限制，请裁剪照片或调整服务器上传限制');
  } finally { photo.close(); }
}

/**
 * A 413 is an explicit request-size rejection, unlike a timeout.
 * Retry once with the same requestId, so an accepted request is never duplicated.
 * The fallback budget includes JSON/Base64, text, device and request metadata.
 */
export async function sendRecordWithPhoto({ payload, requestId, post, compress, onSmallRetry }) {
  const original = { ...payload, requestId };
  try { return await post(original); }
  catch (error) {
    if (error?.status !== 413 || !payload.image || !compress || bytes(original) <= SMALL_REQUEST_BUDGET) throw error;
    const budget = SMALL_REQUEST_BUDGET - bytes({ ...original, image: '' }) - 32;
    const image = await compress(budget);
    const reduced = { ...original, image };
    if (bytes(reduced) > SMALL_REQUEST_BUDGET || image.length >= payload.image.length) throw error;
    onSmallRetry?.();
    return post(reduced);
  }
}

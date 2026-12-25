export const MAX_FEEDBACK_SCREENSHOTS = 4;
export const MAX_FEEDBACK_FILE_BYTES = 20 * 1024 * 1024;

// Clipboard items and files often contain the same image; use one representation.
export function clipboardImages(clipboard) {
  const items = Array.from(clipboard?.items || []);
  const images = items.filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(Boolean);
  return images.length ? images : Array.from(clipboard?.files || []).filter(file => file.type.startsWith('image/'));
}

export function feedbackUploadFiles(files, existingCount) {
  const chosen = Array.from(files || []);
  if (chosen.length + existingCount > MAX_FEEDBACK_SCREENSHOTS) throw new Error('每条反馈最多4张截图');
  for (const file of chosen) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) throw new Error('请选择 PNG、JPG 或 WebP 图片');
    if (file.size > MAX_FEEDBACK_FILE_BYTES) throw new Error('截图不能超过20MB');
  }
  return chosen;
}

export const SIZE_CHART_MAX_BYTES = 5 * 1024 * 1024;
export const SIZE_CHART_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_EDGE = 2000;

function readData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result.split(',')[1] : '';
      if (result) resolve(result);
      else reject(new Error('图片读取失败，请重新选择。'));
    };
    reader.onerror = () => reject(new Error('图片读取失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法打开这张图片，请使用有效的 PNG、JPEG 或 WebP 图片。')); };
    image.src = url;
  });
}

// Keep ordinary images byte-for-byte. Large charts are resized once, with no
// target file size or repeated lossy encoding that could erase small numbers.
export async function prepareSizeChartImage(file) {
  if (!file || !SIZE_CHART_IMAGE_TYPES.includes(file.type)) throw new Error('尺码表仅支持 PNG、JPEG、WebP 图片。');
  if (!file.size) throw new Error('这张图片是空文件，请重新选择。');
  if (file.size > SIZE_CHART_MAX_BYTES) throw new Error('图片超过 5MB，请裁剪到尺码表区域后重新上传。');
  const decoded = await loadImage(file);
  const originalWidth = decoded.naturalWidth, originalHeight = decoded.naturalHeight;
  if (!originalWidth || !originalHeight) throw new Error('无法读取图片尺寸，请重新选择。');
  if (Math.max(originalWidth, originalHeight) > 20000 || originalWidth * originalHeight > 40000000) throw new Error('图片尺寸过大，请裁剪到尺码表区域后重新上传。');
  const scale = Math.min(1, MAX_EDGE / Math.max(originalWidth, originalHeight));
  let upload = file, width = originalWidth, height = originalHeight;
  if (scale < 1) {
    width = Math.max(1, Math.round(originalWidth * scale));
    height = Math.max(1, Math.round(originalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理大图，请裁剪图片后上传。');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(decoded, 0, 0, width, height);
    upload = await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片处理失败，请裁剪图片后上传。')), file.type, 0.94));
  }
  if (upload.size > SIZE_CHART_MAX_BYTES) throw new Error('处理后的图片仍超过 5MB，请裁剪到尺码表区域后重新上传。');
  const mimeType = upload.type || file.type;
  if (!SIZE_CHART_IMAGE_TYPES.includes(mimeType)) throw new Error('浏览器无法生成受支持的图片，请裁剪图片后上传。');
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mimeType];
  const baseName = (file.name || '尺码表截图').replace(/\.[^.]+$/, '').slice(0, 160);
  return {
    data: await readData(upload), mimeType, name: baseName + '.' + extension,
    width, height, bytes: upload.size, originalWidth, originalHeight, resized: scale < 1,
  };
}

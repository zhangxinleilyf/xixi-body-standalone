// The public library stores at most 768 px; budget the complete JSON body,
// including Base64 overhead, not just the binary JPEG size.
// Leave headroom below NAS reverse-proxy 250 KB request limits.
export const IMAGE_UPLOAD_BUDGET=230_000;
export const SMALL_IMAGE_UPLOAD_BUDGET=110_000;

export function generatedImagePayload(picture, budget=IMAGE_UPLOAD_BUDGET) {
  if (!picture || picture.isEmpty()) throw new Error('Codex 未返回有效图片。');
  const size=picture.getSize();
  if (!size.width || !size.height) throw new Error('图片尺寸无效。');
  let scale=Math.min(1,768/Math.max(size.width,size.height));
  for(let round=0;round<8;round++){
    const width=Math.round(size.width*scale),height=Math.round(size.height*scale);
    if(Math.min(width,height)<128) break;
    const frame=scale<1?picture.resize({width,height,quality:'best'}):picture;
    for(const quality of [88,80,72,64,56,48,40]){
      const jpeg=frame.toJPEG(quality);
      if(!jpeg.length) continue;
      const payload={image:'data:image/jpeg;base64,'+jpeg.toString('base64')};
      if(Buffer.byteLength(JSON.stringify(payload),'utf8')<=budget) return payload;
    }
    scale*=.8;
  }
  throw new Error('生成图片无法压缩至上传限制。');
}

export async function uploadGeneratedImage(send,payload,picture) {
  try { return await send(payload); }
  catch(error) {
    if(error?.status!==413 || !picture || Buffer.byteLength(JSON.stringify(payload),'utf8')<=SMALL_IMAGE_UPLOAD_BUDGET) throw error;
    // Explicit rejection, so reuse the exact image with a smaller request.
    return send(generatedImagePayload(picture,SMALL_IMAGE_UPLOAD_BUDGET));
  }
}

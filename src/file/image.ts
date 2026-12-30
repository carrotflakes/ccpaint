export async function decodeImage(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error(`「${file.name}」は画像として読めません`);
  }
}

/** 画像を読む。紙より大きければ、縦横の比を保って収まるように縮める */
export async function readImage(file: File, width: number, height: number): Promise<{ bitmap: ImageBitmap; shrunk: boolean }> {
  const bitmap = await decodeImage(file);
  const scale = Math.min(1, width / bitmap.width, height / bitmap.height);
  if (scale === 1) return { bitmap, shrunk: false };
  const small = await createImageBitmap(bitmap, {
    resizeWidth: Math.max(1, Math.round(bitmap.width * scale)),
    resizeHeight: Math.max(1, Math.round(bitmap.height * scale)),
    resizeQuality: 'high',
  });
  bitmap.close();
  return { bitmap: small, shrunk: true };
}

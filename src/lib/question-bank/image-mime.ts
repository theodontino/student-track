export function isBmpMimeType(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return normalized === "image/bmp" || normalized === "image/x-ms-bmp";
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];
export const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

export function hasPngSignature(bytes) {
  return signature.every((value, index) => bytes[index] === value);
}

/** Read the physical pixel dimensions from a complete IHDR. Chunk integrity is checked separately. */
export function readPngHeader(bytes) {
  if (bytes.length < 33 || !hasPngSignature(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

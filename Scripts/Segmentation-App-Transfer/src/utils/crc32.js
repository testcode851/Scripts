const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

/** CRC-32 used by PNG and ZIP. Offsets refer to the supplied byte view, with end exclusive. */
export function crc32(bytes, start = 0, end = bytes.length) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > bytes.length) {
    throw new RangeError("Invalid CRC-32 byte range.");
  }
  let crc = 0xffffffff;
  for (let index = start; index < end; index += 1) {
    crc = (crc >>> 8) ^ table[(crc ^ bytes[index]) & 255];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

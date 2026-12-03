/** Return the decoded byte length of padded Base64, or -1 for malformed or empty input. */
export function base64ByteLength(encoded) {
  if (typeof encoded !== "string" || !encoded.length || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return -1;
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  return encoded.length / 4 * 3 - padding;
}

export function rawBase64(bytes) {
  const parts = [];
  // Full chunks contain a multiple of three bytes so only the final chunk can add Base64 padding.
  for (let start = 0; start < bytes.length; start += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))));
  }
  return parts.join("");
}

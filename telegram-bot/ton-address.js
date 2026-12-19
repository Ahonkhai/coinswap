// TON user-friendly mainnet basechain wallet address: tag + workchain + account + CRC16-XMODEM.
// Require the checksummed form for user input; compare raw account IDs only inside the watcher.
export function tonAccount(address) {
  if (typeof address !== 'string' || !/^[A-Za-z0-9_+/-]{48}$/.test(address)) return null;
  const bytes = Uint8Array.from(atob(address.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  if (![0x11, 0x51].includes(bytes[0]) || bytes[1] !== 0) return null;
  let crc = 0;
  for (const byte of bytes.subarray(0, 34)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  if (crc !== bytes[34] * 256 + bytes[35] || !bytes.subarray(2, 34).some(Boolean)) return null;
  return '0:' + Array.from(bytes.subarray(2, 34), (v) => v.toString(16).padStart(2, '0')).join('');
}

// Board / frequency identifiers — lifted from uploader.Uploader.Board / .Frequency
// (only the names referenced by the configurator are needed).

export const BOARD_NAMES = {
  0x42: "DEVICE_ID_HM_TRP",
  0x43: "DEVICE_ID_RFD900",
  0x44: "DEVICE_ID_RFD900A",
  0x45: "DEVICE_ID_RFD900P",
  0x46: "DEVICE_ID_RFD900U",
  0x47: "DEVICE_ID_RFD900X",
  0x48: "DEVICE_ID_RFD900UX",
  0x49: "DEVICE_ID_RFD900X2",
  0x4A: "DEVICE_ID_RFD900UX2",
};

export function boardName(idStr) {
  const n = Number(idStr);
  if (Number.isFinite(n) && BOARD_NAMES[n]) return BOARD_NAMES[n];
  return idStr;
}

export const FREQ_NAMES = {
  433: "FREQ_433",
  470: "FREQ_470",
  868: "FREQ_868",
  915: "FREQ_915",
  916: "FREQ_915",
};

export function freqName(idStr) {
  const s = String(idStr).toLowerCase().replace("x", "");
  let n = parseInt(s, s.includes("a") || s.includes("b") || s.includes("c") || s.includes("d") || s.includes("e") || s.includes("f") ? 16 : 10);
  if (!Number.isFinite(n)) return idStr;
  if (FREQ_NAMES[n]) return FREQ_NAMES[n];
  return String(n);
}

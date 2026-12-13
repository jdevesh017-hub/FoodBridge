const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats an ISO date string into an Indian-friendly date format such as "13 Dec 2026".
 */
export function formatIndianDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const day = String(date.getDate()).padStart(2, '0');
  const month = SHORT_MONTHS[date.getMonth()];
  const year = date.getFullYear();
  return `${day} ${month} ${year}`;
}

/**
 * Formats an ISO date string into "13 Dec 2026, 04:27 PM".
 */
export function formatIndianDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const timeStr = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatIndianDate(isoString)}, ${timeStr}`;
}

/**
 * Produces a readable receipt reference (e.g. "FB-5024-0ZAC2C") from an internal receiptId
 * while keeping the original internal unique ID untouched in persisted data and audit logs.
 */
export function formatReceiptReference(receiptId: string): string {
  if (!receiptId) return 'FB-RECEIPT';
  const cleaned = receiptId.replace(/^rcpt_/i, '');
  const parts = cleaned.split('_').filter(Boolean);
  if (parts.length >= 2 && /^\d{6,}$/.test(parts[0])) {
    const tailDigits = parts[0].slice(-4);
    const code = parts.slice(1).join('-').toUpperCase();
    return `FB-${tailDigits}-${code}`;
  }
  return `FB-${cleaned.replace(/_/g, '-').toUpperCase()}`;
}

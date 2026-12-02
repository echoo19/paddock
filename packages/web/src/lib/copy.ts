/** Falls back to execCommand where the Clipboard API is unavailable (file://, a frame). */
export function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText)
    return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
  return legacyCopy(text);
}

function legacyCopy(text: string): Promise<void> {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'visually-hidden';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy')
      ? Promise.resolve()
      : Promise.reject(new Error('copy refused'));
  } finally {
    ta.remove();
  }
}

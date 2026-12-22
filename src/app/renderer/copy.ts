/** Puts text on the clipboard, or says why it could not. */
export const copyText = (text: string): Promise<void> =>
  navigator.clipboard === undefined ? Promise.reject(new Error('the clipboard is not available here')) : navigator.clipboard.writeText(text);

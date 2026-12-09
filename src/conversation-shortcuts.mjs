export function isConversationModeShortcut(event) {
  if (!event?.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return false;
  if (event.type && event.type !== 'keydown') return false;
  // Code identifies the physical key even if an input method reports Process.
  if (event.code && event.code !== 'Unidentified') return event.code === 'KeyE';
  return typeof event.key === 'string' && event.key.toLowerCase() === 'e';
}

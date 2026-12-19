// Gesture state uses a monotonic clock; charging never performs I/O.
export function createSlideToBuzz({ endThreshold = 0.95, keyboardStep = 0.12,
  now = () => performance.now(), maxPulseMs = 2000 } = {}) {
  let progress = 0, dragging = false, disabled = false;
  let startX = 0, width = 1, chargeStart = null, confirmKey = null;
  const chargeMs = () => chargeStart === null ? 0 :
    Math.min(maxPulseMs, Math.max(0, Math.floor(now() - chargeStart)));
  function reset() {
    progress = 0; dragging = false; chargeStart = null; confirmKey = null;
    return { progress: 0, fire: false, pulseMs: 0 };
  }
  function move(value) {
    progress = Math.max(0, Math.min(1, value));
    if (progress >= endThreshold) { if (chargeStart === null) chargeStart = now(); }
    else chargeStart = null;
    return { progress, fire: false };
  }
  function release() {
    const pulseMs = chargeMs();
    const fire = !disabled && progress >= endThreshold && pulseMs > 0;
    reset();
    return { progress: 0, fire, pulseMs: fire ? pulseMs : 0 };
  }
  return {
    get progress() { return progress; }, get dragging() { return dragging; },
    get disabled() { return disabled; }, get chargeMs() { return chargeMs(); },
    get charging() { return chargeStart !== null; },
    setDisabled(value) { disabled = Boolean(value); if (disabled) reset(); },
    reset, cancel: reset,
    pointerDown(x, trackWidth) {
      if (disabled || dragging) return { progress, fire: false };
      reset(); dragging = true; startX = x; width = Math.max(1, trackWidth);
      return { progress, fire: false };
    },
    pointerMove(x) {
      return disabled || !dragging ? { progress, fire: false } : move((x - startX) / width);
    },
    pointerUp() { return dragging ? release() : reset(); },
    keyDown(key) {
      if (disabled || dragging) return { progress, fire: false };
      if (key === 'Escape' || key === 'Home') return reset();
      // Position first, then hold Enter/Space to charge; release to confirm.
      if (key === 'End') { chargeStart = null; progress = 1; }
      if (key.startsWith('Arrow')) {
        progress = Math.max(0, Math.min(1, progress +
          (['ArrowRight', 'ArrowUp'].includes(key) ? keyboardStep : -keyboardStep)));
        chargeStart = null;
      }
      if ((key === 'Enter' || key === ' ') && progress >= endThreshold && !confirmKey) {
        confirmKey = key; chargeStart = now();
      }
      return { progress, fire: false };
    },
    keyUp(key) { return key === confirmKey ? release() : { progress, fire: false }; },
  };
}

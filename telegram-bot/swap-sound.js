// Quiet, short minted-glass cues. No audio device is opened until the listener opts in.
export function bindChime(button) {
  let ctx,
    enabled = false;
  const notes = { copy: [659], awaiting: [523, 784], received: [587, 740], paid: [523, 659, 784] };
  function play(cue) {
    if (!enabled || ctx?.state !== 'running' || document.hidden) return;
    notes[cue].forEach((frequency, i) => {
      const at = ctx.currentTime + i * 0.063,
        end = at + 0.19;
      const tone = ctx.createOscillator(),
        gain = ctx.createGain();
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.045, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      tone.connect(gain).connect(ctx.destination);
      tone.onended = () => {
        tone.disconnect();
        gain.disconnect();
      };
      tone.start(at);
      tone.stop(end);
    });
  }
  button.hidden = !window.AudioContext;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (!enabled) {
        ctx ??= new AudioContext();
        await ctx.resume();
        enabled = ctx.state === 'running';
      } else {
        enabled = false;
        await ctx.suspend();
      }
    } catch {
      enabled = false;
    }
    button.setAttribute('aria-pressed', String(enabled));
    button.querySelector('span').textContent = enabled ? 'Sound on' : 'Sound off';
    button.disabled = false;
    if (enabled) play('awaiting');
  });
  return { play };
}

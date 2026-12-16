import { useCallback, useEffect, useRef } from "react";

export function useChime() {
  const context = useRef<AudioContext | null>(null);

  // Invoke directly in a Start or Add tap, before awaiting payment.
  const enableAudio = useCallback(() => {
    try {
      const audio = (context.current ??= new AudioContext());
      void audio.resume().catch(() => {});
    } catch {
      // Web Audio can be unavailable or blocked by browser policy.
    }
  }, []);

  const chime = useCallback(() => {
    const audio = context.current;
    if (!audio) return;

    try {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const now = audio.currentTime;
      tone.frequency.value = 880;
      volume.gain.setValueAtTime(0, now);
      volume.gain.linearRampToValueAtTime(0.12, now + 0.01);
      volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
      tone.connect(volume).connect(audio.destination);
      tone.start(now);
      tone.stop(now + 0.37);
    } catch {
      // A failed chime must never interrupt the countdown.
    }
  }, []);

  useEffect(() => () => {
    void context.current?.close().catch(() => {});
    context.current = null;
  }, []);

  return { enableAudio, chime };
}

class SoundEffects {
  private ctx: AudioContext | null = null;
  private muted = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  public setMuted(val: boolean): void {
    this.muted = val;
  }

  private getContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    gainVal = 0.08,
    delay = 0
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  public playCardDraw(): void {
    const jitter = 0.94 + Math.random() * 0.12;
    this.playTone(440 * jitter, 680 * jitter, 0.075, 'sine', 0.05);
  }

  public playLandDrop(): void {
    const jitter = 0.95 + Math.random() * 0.1;
    this.playTone(150 * jitter, 75 * jitter, 0.12, 'triangle', 0.09);
  }

  public playManaTap(): void {
    const jitter = 0.95 + Math.random() * 0.1;
    this.playTone(620 * jitter, 880 * jitter, 0.09, 'sine', 0.055);
  }

  public playSpellCast(): void {
    this.playTone(330, 495, 0.14, 'triangle', 0.07, 0);
    this.playTone(440, 660, 0.16, 'sine', 0.06, 0.04);
  }

  public playResolve(): void {
    this.playTone(523.25, 659.25, 0.12, 'sine', 0.065);
  }

  public playCombatHit(): void {
    this.playTone(190, 58, 0.16, 'sawtooth', 0.08);
    this.playTone(110, 42, 0.18, 'triangle', 0.09, 0.02);
  }

  public playPhaseStep(): void {
    this.playTone(360, 400, 0.05, 'sine', 0.035);
  }

  public playVictory(): void {
    this.playTone(392, 392, 0.14, 'triangle', 0.08, 0);
    this.playTone(493.88, 493.88, 0.14, 'triangle', 0.08, 0.11);
    this.playTone(587.33, 587.33, 0.16, 'triangle', 0.08, 0.22);
    this.playTone(783.99, 783.99, 0.35, 'triangle', 0.09, 0.34);
  }

  public playDefeat(): void {
    this.playTone(311.13, 293.66, 0.18, 'sawtooth', 0.06, 0);
    this.playTone(261.63, 220, 0.22, 'sawtooth', 0.06, 0.16);
    this.playTone(196, 130.81, 0.38, 'triangle', 0.08, 0.32);
  }
}

export const sfx = new SoundEffects();

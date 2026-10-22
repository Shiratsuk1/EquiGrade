/**
 * 衡准 · 专属通知提示音合成与播放引擎
 *
 * 采用 Web Audio API 原生合成“晶透双重奏”（Prism Crystal Chime），专用于高中物理改卷工作台：
 * - 纯三音和弦升调琶音：E5 (659.25Hz) -> B5 (987.77Hz) -> E6 (1318.51Hz)
 * - 泛音晶体微颤：高频 G#6 (1661.22Hz) 与高次谐波水晶泛音叠加
 * - 自然指数衰减包络：0.008s 微软启动消除数码破音，1.4s 柔和空间余韵
 * - 免除通用 Windows 系统俗套“咚/叮”音效，在后台运行或窗口最小化时具有极高辨识度
 * - 防连击防爆破防抖保护（默认 1200ms 防抖间隔）
 */

let audioContextInstance: AudioContext | null = null;
let lastPlayedAt = 0;

export function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioContextInstance || audioContextInstance.state === "closed") {
    audioContextInstance = new AudioCtx();
  }
  if (audioContextInstance.state === "suspended") {
    void audioContextInstance.resume().catch(() => undefined);
  }
  return audioContextInstance;
}

export function resetNotificationSoundStateForTesting(): void {
  lastPlayedAt = 0;
  if (audioContextInstance && audioContextInstance.state !== "closed") {
    try {
      void audioContextInstance.close();
    } catch {
      // 忽略关闭测试 context 异常
    }
  }
  audioContextInstance = null;
}

export interface SoundNoteSpec {
  time: number;
  freq: number;
  harmonicFreq: number;
  duration: number;
  gain: number;
}

export const PRISM_CHIME_NOTES: readonly SoundNoteSpec[] = [
  { time: 0.0, freq: 659.25, harmonicFreq: 1318.5, duration: 0.55, gain: 0.8 },   // E5
  { time: 0.08, freq: 987.77, harmonicFreq: 1975.54, duration: 0.75, gain: 0.85 }, // B5
  { time: 0.16, freq: 1318.51, harmonicFreq: 2637.02, duration: 1.35, gain: 1.0 }, // E6
  { time: 0.22, freq: 1661.22, harmonicFreq: 3322.44, duration: 1.1, gain: 0.4 }   // G#6 微泛音闪烁
];

/**
 * 播放专属独特提示音（晶透双重奏）
 * @param force 为 true 时忽略防抖立即播放（用于设置页试听与测试）
 * @returns 是否成功发起音频调度
 */
export function playUniqueNotificationSound(force = false): boolean {
  const now = Date.now();
  if (!force && now - lastPlayedAt < 1200) {
    return false; // 防抖，避免短时间内连续事件触发杂乱重叠
  }
  lastPlayedAt = now;

  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;

  try {
    const startTime = ctx.currentTime;

    // 主音量节点，控制整体舒适清晰音量（不过载、不爆音）
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.26, startTime);
    masterGain.connect(ctx.destination);

    for (const note of PRISM_CHIME_NOTES) {
      const noteStart = startTime + note.time;
      const noteStop = noteStart + note.duration;

      // 音符增益包络
      const noteGain = ctx.createGain();
      noteGain.gain.setValueAtTime(0.0001, noteStart);
      // 8ms 平滑起振防爆音
      noteGain.gain.linearRampToValueAtTime(note.gain, noteStart + 0.008);
      // 自然对数余韵衰减
      noteGain.gain.exponentialRampToValueAtTime(0.0001, noteStop);
      noteGain.connect(masterGain);

      // 基频振荡器（纯净正弦波）
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, noteStart);
      osc.connect(noteGain);
      osc.start(noteStart);
      osc.stop(noteStop);

      // 泛音振荡器（轻柔正弦泛音，增加水晶质感）
      const harmonicOsc = ctx.createOscillator();
      harmonicOsc.type = "sine";
      harmonicOsc.frequency.setValueAtTime(note.harmonicFreq, noteStart);
      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.22, noteStart);
      harmonicOsc.connect(harmonicGain);
      harmonicGain.connect(noteGain);
      harmonicOsc.start(noteStart);
      harmonicOsc.stop(noteStop);
    }

    return true;
  } catch (err) {
    console.warn("[notificationSound] 播放独特提示音异常", err);
    return false;
  }
}

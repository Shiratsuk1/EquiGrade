import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRISM_CHIME_NOTES,
  playUniqueNotificationSound,
  resetNotificationSoundStateForTesting
} from "./notificationSound.js";

describe("notificationSound", () => {
  beforeEach(() => {
    resetNotificationSoundStateForTesting();
  });

  afterEach(() => {
    resetNotificationSoundStateForTesting();
    vi.restoreAllMocks();
  });

  it("defines pleasant, distinctive ascending chord notes", () => {
    expect(PRISM_CHIME_NOTES.length).toBeGreaterThanOrEqual(3);
    // 升调特性：基频随时间递增
    expect(PRISM_CHIME_NOTES[0].freq).toBeLessThan(PRISM_CHIME_NOTES[1].freq);
    expect(PRISM_CHIME_NOTES[1].freq).toBeLessThan(PRISM_CHIME_NOTES[2].freq);
    // 验证基准音为 E5 -> B5 -> E6 纯五度与纯八度晶体和弦
    expect(PRISM_CHIME_NOTES[0].freq).toBeCloseTo(659.25, 1);
    expect(PRISM_CHIME_NOTES[1].freq).toBeCloseTo(987.77, 1);
    expect(PRISM_CHIME_NOTES[2].freq).toBeCloseTo(1318.51, 1);
  });

  it("handles environment without window or AudioContext gracefully", () => {
    const originalWindow = globalThis.window;
    delete (globalThis as Record<string, unknown>).window;

    const result = playUniqueNotificationSound();
    expect(result).toBe(false);

    globalThis.window = originalWindow;
  });

  it("schedules Web Audio oscillators and gains correctly when AudioContext is present", () => {
    if (!globalThis.window) {
      globalThis.window = {} as unknown as Window & typeof globalThis;
    }
    const mockCreatedOscillators: any[] = [];
    const mockCreatedGains: any[] = [];

    const mockOscillator = () => {
      const osc = {
        type: "sine",
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn()
      };
      mockCreatedOscillators.push(osc);
      return osc;
    };

    const mockGain = () => {
      const gain = {
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn()
        },
        connect: vi.fn()
      };
      mockCreatedGains.push(gain);
      return gain;
    };

    const mockAudioContext = vi.fn().mockImplementation(() => ({
      state: "running",
      currentTime: 10,
      destination: {},
      createOscillator: vi.fn(mockOscillator),
      createGain: vi.fn(mockGain),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    }));

    (window as unknown as { AudioContext: unknown }).AudioContext = mockAudioContext;

    const played = playUniqueNotificationSound(true);
    expect(played).toBe(true);

    // 验证主增益节点已连接到目标
    expect(mockCreatedGains.length).toBeGreaterThan(0);
    // 每个音符有基频+泛音振荡器，共 4 个音符 * 2 = 8 个振荡器
    expect(mockCreatedOscillators.length).toBe(8);

    // 验证所有振荡器均已启动并设置停止时刻
    for (const osc of mockCreatedOscillators) {
      expect(osc.start).toHaveBeenCalled();
      expect(osc.stop).toHaveBeenCalled();
      expect(osc.frequency.setValueAtTime).toHaveBeenCalled();
    }
  });

  it("enforces debounce protection unless force is true", () => {
    if (!globalThis.window) {
      globalThis.window = {} as unknown as Window & typeof globalThis;
    }
    const mockAudioContext = vi.fn().mockImplementation(() => ({
      state: "running",
      currentTime: 10,
      destination: {},
      createOscillator: () => ({
        type: "sine",
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn()
      }),
      createGain: () => ({
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn()
        },
        connect: vi.fn()
      }),
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined)
    }));

    (window as unknown as { AudioContext: unknown }).AudioContext = mockAudioContext;

    // 第一次播放：成功
    const first = playUniqueNotificationSound();
    expect(first).toBe(true);

    // 紧接着立即播放（未加 force）：受防抖保护拦截
    const second = playUniqueNotificationSound();
    expect(second).toBe(false);

    // 强制播放（如设置页试听/测试按钮）：放行
    const forced = playUniqueNotificationSound(true);
    expect(forced).toBe(true);
  });
});

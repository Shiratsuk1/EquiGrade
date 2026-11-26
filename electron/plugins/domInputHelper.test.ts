import { describe, expect, it, vi } from "vitest";
import {
  matchesStrictInputScore,
  parseStrictInputScore,
  setControlledInputValue
} from "./domInputHelper.js";

describe("domInputHelper", () => {
  describe("parseStrictInputScore & matchesStrictInputScore", () => {
    it("returns undefined for empty, whitespace, non-numeric, or non-decimal strings", () => {
      expect(parseStrictInputScore("")).toBeUndefined();
      expect(parseStrictInputScore("   \t\n ")).toBeUndefined();
      expect(parseStrictInputScore(null)).toBeUndefined();
      expect(parseStrictInputScore(undefined)).toBeUndefined();
      expect(parseStrictInputScore("NaN")).toBeUndefined();
      expect(parseStrictInputScore("Infinity")).toBeUndefined();
      expect(parseStrictInputScore("0x10")).toBeUndefined();
      expect(parseStrictInputScore("1e2")).toBeUndefined();
      expect(parseStrictInputScore("12分")).toBeUndefined();
      expect(matchesStrictInputScore("", 0)).toBe(false);
      expect(matchesStrictInputScore("   ", 0)).toBe(false);
    });

    it("parses valid numeric score strings including zero and decimals", () => {
      expect(parseStrictInputScore("0")).toBe(0);
      expect(parseStrictInputScore(" 0.0 ")).toBe(0);
      expect(parseStrictInputScore("12")).toBe(12);
      expect(parseStrictInputScore("12.5")).toBe(12.5);
      expect(parseStrictInputScore(".5")).toBe(0.5);
      expect(matchesStrictInputScore("0", 0)).toBe(true);
      expect(matchesStrictInputScore("12.50", 12.5)).toBe(true);
      expect(matchesStrictInputScore("12", 12.5)).toBe(false);
    });
  });

  describe("setControlledInputValue", () => {
    it("focuses with preventScroll, invokes native value setter, syncs React _valueTracker, and dispatches InputEvent/keyup/change/blur", () => {
      const dispatched: Array<{ kind: string; type: string; init?: Record<string, unknown> }> = [];
      class FakeEvent {
        readonly kind = "Event";
        constructor(readonly type: string, readonly init?: Record<string, unknown>) {}
      }
      class FakeInputEvent {
        readonly kind = "InputEvent";
        constructor(readonly type: string, readonly init?: Record<string, unknown>) {}
      }
      class FakeKeyboardEvent {
        readonly kind = "KeyboardEvent";
        constructor(readonly type: string, readonly init?: Record<string, unknown>) {}
      }

      const prototype: Record<string, unknown> = {};
      const nativeSetter = vi.fn(function (this: { value: string }, val: string) {
        this.value = val;
      });
      Object.defineProperty(prototype, "value", {
        configurable: true,
        set: nativeSetter
      });

      const trackerSetValue = vi.fn();
      const input = {
        value: "5",
        focus: vi.fn(),
        _valueTracker: { setValue: trackerSetValue },
        dispatchEvent: vi.fn((event: { kind: string; type: string; init?: Record<string, unknown> }) => {
          dispatched.push(event);
          return true;
        }),
        ownerDocument: {
          defaultView: {
            HTMLInputElement: { prototype },
            Event: FakeEvent,
            InputEvent: FakeInputEvent,
            KeyboardEvent: FakeKeyboardEvent
          }
        }
      } as unknown as HTMLInputElement;

      setControlledInputValue(input, "12");

      expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(nativeSetter).toHaveBeenCalledWith("12");
      expect(input.value).toBe("12");
      expect(trackerSetValue).toHaveBeenCalledWith("5");
      expect(dispatched).toEqual([
        { kind: "InputEvent", type: "input", init: { bubbles: true, composed: true, data: "12", inputType: "insertText" } },
        { kind: "KeyboardEvent", type: "keyup", init: { bubbles: true } },
        { kind: "Event", type: "change", init: { bubbles: true, composed: true } },
        { kind: "Event", type: "blur", init: { bubbles: true, composed: true } }
      ]);

      // Setting the same value again forces tracker to "" so React still sees a delta
      trackerSetValue.mockClear();
      setControlledInputValue(input, "12");
      expect(trackerSetValue).toHaveBeenCalledWith("");
    });

    it("falls back to Event when InputEvent/KeyboardEvent are unavailable", () => {
      const dispatched: Array<{ type: string }> = [];
      class FakeEvent {
        constructor(readonly type: string, readonly init?: unknown) {}
      }
      const prototype: Record<string, unknown> = {};
      Object.defineProperty(prototype, "value", {
        configurable: true,
        set(this: { value: string }, val: string) {
          this.value = val;
        }
      });

      const input = {
        value: "",
        focus: vi.fn(),
        dispatchEvent: vi.fn((event: { type: string }) => {
          dispatched.push(event);
          return true;
        }),
        ownerDocument: {
          defaultView: {
            HTMLInputElement: { prototype },
            Event: FakeEvent
          }
        }
      } as unknown as HTMLInputElement;

      setControlledInputValue(input, 0);

      expect(input.value).toBe("0");
      expect(dispatched.map((e) => e.type)).toEqual(["input", "keyup", "change", "blur"]);
    });

    it("throws the provided error message when native value setter is unavailable", () => {
      const input = {
        value: "",
        ownerDocument: { defaultView: { HTMLInputElement: { prototype: {} } } }
      } as unknown as HTMLInputElement;

      expect(() => setControlledInputValue(input, "8", "无法访问智学网分数输入框")).toThrow("无法访问智学网分数输入框");
    });
  });
});

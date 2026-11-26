const STRICT_DECIMAL_SCORE_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * Strictly parses a score input string.
 * Rejects empty/whitespace strings so `Number("") === 0` can never falsely verify a 0-score write.
 */
export function parseStrictInputScore(raw: string | null | undefined): number | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !STRICT_DECIMAL_SCORE_PATTERN.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function matchesStrictInputScore(raw: string | null | undefined, expected: number, epsilon = 1e-6): boolean {
  const parsed = parseStrictInputScore(raw);
  return parsed !== undefined && Math.abs(parsed - expected) <= epsilon;
}

type ReactTrackedInput = HTMLInputElement & {
  _valueTracker?: {
    setValue?: (value: string) => void;
  };
};

type InputWindowConstructors = {
  HTMLInputElement?: { prototype?: object };
  Event?: typeof Event;
  InputEvent?: typeof InputEvent;
  KeyboardEvent?: typeof KeyboardEvent;
};

/**
 * Writes a value to a controlled/native HTMLInputElement so React 18/19, Vue/ElementUI,
 * jQuery, and native listeners reliably observe the state transition.
 */
export function setControlledInputValue(
  input: HTMLInputElement,
  value: string | number,
  errorMessage = "无法访问网页评分输入框"
): void {
  const view = (input.ownerDocument?.defaultView
    ?? (typeof window !== "undefined" ? window : undefined)) as InputWindowConstructors | undefined;
  const inputPrototype = view?.HTMLInputElement?.prototype
    ?? (typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : undefined);
  const setter = inputPrototype
    ? Object.getOwnPropertyDescriptor(inputPrototype, "value")?.set
    : undefined;
  if (!setter) throw new Error(errorMessage);

  const nextValue = String(value);

  if (typeof input.focus === "function") {
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
  }

  const prev = input.value;
  setter.call(input, nextValue);

  // Defensively synchronize React 18/19 internal value tracker so synthetic onChange fires.
  try {
    const tracker = (input as ReactTrackedInput)._valueTracker;
    tracker?.setValue?.(prev === nextValue ? "" : prev);
  } catch {
    // Non-React inputs or frozen trackers are safe to ignore.
  }

  const EventCtor = view?.Event ?? (typeof Event !== "undefined" ? Event : undefined);
  const InputEventCtor = view?.InputEvent ?? (typeof InputEvent !== "undefined" ? InputEvent : undefined);
  const KeyboardEventCtor = view?.KeyboardEvent ?? (typeof KeyboardEvent !== "undefined" ? KeyboardEvent : undefined);

  if (typeof input.dispatchEvent !== "function" || !EventCtor) return;

  let inputEvent: Event;
  if (InputEventCtor) {
    try {
      inputEvent = new InputEventCtor("input", {
        bubbles: true,
        composed: true,
        data: nextValue,
        inputType: "insertText"
      });
    } catch {
      inputEvent = new EventCtor("input", { bubbles: true, composed: true });
    }
  } else {
    inputEvent = new EventCtor("input", { bubbles: true, composed: true });
  }
  input.dispatchEvent(inputEvent);

  let keyupEvent: Event;
  if (KeyboardEventCtor) {
    try {
      keyupEvent = new KeyboardEventCtor("keyup", { bubbles: true });
    } catch {
      keyupEvent = new EventCtor("keyup", { bubbles: true });
    }
  } else {
    keyupEvent = new EventCtor("keyup", { bubbles: true });
  }
  input.dispatchEvent(keyupEvent);

  input.dispatchEvent(new EventCtor("change", { bubbles: true, composed: true }));
  input.dispatchEvent(new EventCtor("blur", { bubbles: true, composed: true }));
}

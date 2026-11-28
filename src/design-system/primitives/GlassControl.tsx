import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";

export type GlassControlElement = "button" | "a" | "div" | "span";
export type GlassControlTone = "default" | "accent" | "danger";
export type GlassControlSize = "sm" | "md" | "lg";

export type GlassControlProps<T extends GlassControlElement = "button"> = {
  as?: T;
  active?: boolean;
  tone?: GlassControlTone;
  size?: GlassControlSize;
  compact?: boolean;
  loading?: boolean;
  /** Optional right-aligned keyboard shortcut hint cap (e.g. "Ctrl+K"). */
  shortcut?: string;
  className?: string;
  children?: ReactNode;
} & Omit<
  ComponentPropsWithoutRef<T>,
  "as" | "active" | "tone" | "size" | "compact" | "loading" | "shortcut" | "className" | "children"
>;

/**
 * Polymorphic Vibrancy inner control for buttons, nav links (<a href>), and
 * segmented pills placed inside a GlassSurface.
 *
 * Strictly forbids backdrop-filter (enforced in CSS & data-lg-control contract)
 * to eliminate Glass-on-Glass stacking.
 */
export function GlassControl<T extends GlassControlElement = "button">({
  as,
  active = false,
  tone = "default",
  size = "md",
  compact = false,
  loading = false,
  shortcut,
  className,
  children,
  ...rest
}: GlassControlProps<T>) {
  const Component = (as ?? "button") as ElementType;
  const classes = className ? `lg-control ${className}` : "lg-control";

  const extraProps: Record<string, unknown> = { ...rest };
  if (Component === "button" && extraProps.type === undefined) {
    extraProps.type = "button";
  }
  if (loading) {
    extraProps["aria-busy"] = true;
    if (Component === "button" && extraProps.disabled === undefined) {
      extraProps.disabled = true;
    }
  }

  return (
    <Component
      {...extraProps}
      className={classes}
      data-lg-control="true"
      data-active={active ? "true" : "false"}
      data-tone={tone}
      data-size={size}
      data-compact={compact ? "true" : undefined}
      data-loading={loading ? "true" : undefined}
    >
      {children}
      {shortcut ? (
        <kbd className="lg-control-shortcut" aria-hidden="true">
          {shortcut}
        </kbd>
      ) : null}
    </Component>
  );
}

import { describe, expect, it } from "vitest";
import { AGENT_SERVER_UI_DEFAULT_CSS_VARIABLES } from "#/styles/agent-server-ui-style-scope";
import { COLOR_THEMES, DEFAULT_COLOR_THEME } from "./color-themes";
import { getSyntaxHighlighterTheme } from "./syntax-highlighter-themes";
import { getTerminalTheme } from "./terminal-themes";

const luminance = (hex: string) => {
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
};

const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

const { klas } = COLOR_THEMES;
const variables: Record<string, string> = {
  ...AGENT_SERVER_UI_DEFAULT_CSS_VARIABLES,
  ...klas.scale,
  ...klas.tokens,
};
const token = (name: string): string => {
  const reference = /^var\((--[\w-]+)\)$/.exec(variables[name]);
  return reference ? token(reference[1]) : variables[name];
};

const PANELS = ["--oh-color-base", "--oh-surface", "--oh-surface-raised"];

describe("Klas theme", () => {
  it("is the default palette", () => {
    expect(DEFAULT_COLOR_THEME).toBe("klas");
    expect(klas).toMatchObject({ label: "Klas", appearance: "dark" });
  });

  it.each([
    "--oh-foreground",
    "--oh-text-secondary",
    "--oh-text-tertiary",
    "--oh-muted",
    "--oh-text-dim",
    "--oh-text-subtle",
    "--oh-color-primary",
    "--oh-color-success",
    "--oh-warning",
    "--oh-color-danger",
    "--oh-status-error",
    "--oh-info",
  ])("keeps %s readable as text on every panel", (ink) => {
    for (const panel of PANELS)
      expect(contrast(token(ink), token(panel)), panel).toBeGreaterThanOrEqual(
        4.5,
      );
  });

  it("keeps labels readable on filled controls", () => {
    for (const [ink, fill] of [
      ["--oh-accent-foreground", "--oh-color-primary"],
      ["--oh-color-base", "--oh-color-primary"],
      ["--oh-danger-foreground", "--oh-color-danger"],
      ["--oh-contrast", "--oh-interactive-selected"],
      ["--oh-muted", "--oh-interactive-hover"],
    ])
      expect(
        contrast(token(ink), token(fill)),
        `${ink} on ${fill}`,
      ).toBeGreaterThanOrEqual(4.5);
  });

  it("gives control edges and focus a 3:1 boundary", () => {
    for (const edge of ["--oh-border", "--oh-border-input", "--oh-focus"])
      for (const panel of PANELS)
        expect(
          contrast(token(edge), token(panel)),
          `${edge} on ${panel}`,
        ).toBeGreaterThanOrEqual(3);
  });

  it("does not reuse the accent for success", () => {
    for (const role of [
      "--oh-color-success",
      "--oh-success",
      "--oh-status-success",
      "--oh-feedback-success",
    ])
      expect(token(role)).not.toBe(token("--oh-accent"));
  });

  it("keeps code readable on its own surface", () => {
    const palette = getSyntaxHighlighterTheme("klas");
    const surface = palette['pre[class*="language-"]'].background as string;
    for (const [name, style] of Object.entries(palette))
      if (style.color)
        expect(
          contrast(style.color as string, surface),
          name,
        ).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps ANSI colors visible on the terminal surfaces", () => {
    const {
      background: _background,
      foreground: _foreground,
      cursor: _cursor,
      selectionBackground: _selection,
      black,
      ...readable
    } = getTerminalTheme("klas", "#e2eae5");
    for (const panel of ["--oh-color-base", "--oh-surface"]) {
      expect(contrast(black!, token(panel))).toBeGreaterThanOrEqual(3);
      for (const [slot, ink] of Object.entries(readable))
        expect(
          contrast(ink as string, token(panel)),
          `${slot} on ${panel}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

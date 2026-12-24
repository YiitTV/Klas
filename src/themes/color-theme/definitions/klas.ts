import type { AgentServerUICssVariableName } from "#/styles/agent-server-ui-style-scope";
import type { ColorThemeDefinition } from "../types";

// Klas is a dark developer palette: near-black neutrals with a faint green
// cast and one bright green. Green is spent only on the primary action, focus,
// the active navigation item and the logo. Success is a cooler teal, so
// "done / connected" never looks like "press here". Contrast floors are
// asserted in klas-theme.test.ts.

const KLAS_SCALE = {
  "--cool-grey-50": "#f3f8f5",
  "--cool-grey-100": "#e2eae5",
  "--cool-grey-200": "#cbd6cf",
  "--cool-grey-300": "#b0bdb5",
  "--cool-grey-400": "#93a299",
  "--cool-grey-500": "#87978d",
  "--cool-grey-600": "#3b4941",
  "--cool-grey-700": "#2c3731",
  "--cool-grey-800": "#232c27",
  "--cool-grey-900": "#19201c",
  "--cool-grey-925": "#111613",
  "--cool-grey-950": "#0a0d0b",
  "--cool-grey-975": "#050706",
};

const KLAS_HEROUI = {
  "--heroui-background": "140.00 13.04% 4.51%",
  "--heroui-background-foreground": "144.00 26.32% 96.27%",
  "--heroui-foreground-50": "150.00 16.67% 2.35%",
  "--heroui-foreground-100": "140.00 13.04% 4.51%",
  "--heroui-foreground-200": "144.00 12.82% 7.65%",
  "--heroui-foreground-300": "145.71 12.28% 11.18%",
  "--heroui-foreground-400": "146.67 11.39% 15.49%",
  "--heroui-foreground-500": "147.27 11.11% 19.41%",
  "--heroui-foreground-600": "145.71 10.61% 25.88%",
  "--heroui-foreground-700": "142.50 7.14% 56.08%",
  "--heroui-foreground-800": "144.00 7.46% 60.59%",
  "--heroui-foreground-900": "143.08 8.97% 71.57%",
  "--heroui-foreground": "143.08 8.97% 71.57%",
  "--heroui-content1": "144.00 12.82% 7.65%",
  "--heroui-content1-foreground": "142.50 16.00% 90.20%",
  "--heroui-content2": "145.71 12.28% 11.18%",
  "--heroui-content2-foreground": "141.82 11.83% 81.76%",
  "--heroui-content3": "146.67 11.39% 15.49%",
  "--heroui-content3-foreground": "143.08 8.97% 71.57%",
  "--heroui-content4": "147.27 11.11% 19.41%",
  "--heroui-content4-foreground": "144.00 7.46% 60.59%",
  "--heroui-default-50": "150.00 16.67% 2.35%",
  "--heroui-default-100": "140.00 13.04% 4.51%",
  "--heroui-default-200": "144.00 12.82% 7.65%",
  "--heroui-default-300": "145.71 12.28% 11.18%",
  "--heroui-default-400": "146.67 11.39% 15.49%",
  "--heroui-default-500": "147.27 11.11% 19.41%",
  "--heroui-default-600": "145.71 10.61% 25.88%",
  "--heroui-default-700": "142.50 7.14% 56.08%",
  "--heroui-default-800": "144.00 7.46% 60.59%",
  "--heroui-default-900": "143.08 8.97% 71.57%",
  "--heroui-default-foreground": "144.00 26.32% 96.27%",
  "--heroui-default": "146.67 11.39% 15.49%",
  "--heroui-primary": "117.93 78.38% 63.73%",
  "--heroui-primary-foreground": "140.00 13.04% 4.51%",
  "--heroui-focus": "117.93 78.38% 63.73%",
  "--heroui-success": "171.48 62.25% 51.18%",
  "--heroui-success-foreground": "140.00 13.04% 4.51%",
  "--heroui-warning": "40.24 86.32% 62.75%",
  "--heroui-warning-foreground": "140.00 13.04% 4.51%",
  "--heroui-danger": "6.00 83.33% 64.71%",
  "--heroui-danger-foreground": "140.00 13.04% 4.51%",
  "--heroui-divider": "146.67 11.39% 15.49%",
};

const KLAS_TOKENS: Partial<Record<AgentServerUICssVariableName, string>> = {
  // Accent: primary buttons, focus and the logo.
  "--oh-color-primary": "#5feb5a",
  "--oh-color-logo": "#5feb5a",
  "--oh-accent": "#5feb5a",
  "--oh-accent-foreground": "#0a0d0b",
  "--oh-focus": "#5feb5a",
  // Status: teal, amber and coral stay apart from the accent and each other.
  "--oh-color-success": "#35d0ba",
  "--oh-success": "#35d0ba",
  "--oh-status-success": "#35d0ba",
  "--oh-feedback-success": "#35d0ba",
  "--oh-warning": "#f2bc4e",
  "--oh-feedback-warning": "#f2bc4e",
  "--oh-color-danger": "#f0695a",
  "--oh-danger": "#f0695a",
  "--oh-danger-foreground": "#0a0d0b",
  "--oh-status-error": "#ff8272",
  "--oh-feedback-error": "#ff8272",
  "--oh-info": "#74b4ff",
  // Small supporting text needs a lighter step than the selected-row fill.
  "--oh-text-subtle": "#87978d",
  "--oh-modal-title-foreground": "#f3f8f5",
  "--oh-modal-description-foreground": "#b0bdb5",
  // Outlined buttons, fields and switches share this 3:1 edge; rules and
  // dividers inside a panel use the quiet subtle step.
  "--oh-border": "#5e6e65",
  "--oh-border-input": "#5e6e65",
  "--oh-separator": "#2c3731",
};

/** Default Klas palette. */
export const klas: ColorThemeDefinition = {
  label: "Klas",
  appearance: "dark",
  scale: KLAS_SCALE,
  heroui: KLAS_HEROUI,
  tokens: KLAS_TOKENS,
};

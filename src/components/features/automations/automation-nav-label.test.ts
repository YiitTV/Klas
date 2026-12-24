import { expect, it, vi } from "vitest";
import { automationNavLabel } from "./automation-nav-label";

const copy = vi.hoisted(() => ({ sidebarLabel: "Automate" }));
vi.mock("#/manifests/automation-interface", () => ({
  getInterfaceCopy: () => copy,
}));

it.each([
  ["Automate", "Otomatikleştir"],
  ["Custom workflows", "Custom workflows"],
])("resolves the automation navigation label for %s", (label, expected) => {
  copy.sidebarLabel = label;
  expect(automationNavLabel("Otomatikleştir")).toBe(expected);
});

import { getInterfaceCopy } from "#/manifests/automation-interface";

export function automationNavLabel(translatedDefault: string): string {
  const { sidebarLabel } = getInterfaceCopy();
  return sidebarLabel === "Automate" ? translatedDefault : sidebarLabel;
}

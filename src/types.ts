export type ViewLocation = "sidebar" | "main";

export type CustomCommandPlatform = "macos" | "linux" | "windows";

export interface OpenCodeSettings {
  port: number;
  hostname: string;
  autoStart: boolean;
  opencodePath: string;
  projectDirectory: string;
  startupTimeout: number;
  defaultViewLocation: ViewLocation;
  injectWorkspaceContext: boolean;
  maxNotesInContext: number;
  maxSelectionLength: number;
  customCommandMac: string;
  customCommandLinux: string;
  customCommandWindows: string;
  useCustomCommand: boolean;
}

export type StoredOpenCodeSettings = Partial<OpenCodeSettings> & {
  customCommand?: string;
};

export const DEFAULT_SETTINGS: OpenCodeSettings = {
  port: 14096,
  hostname: "127.0.0.1",
  autoStart: false,
  opencodePath: "opencode",
  projectDirectory: "",
  startupTimeout: 45000,
  defaultViewLocation: "sidebar",
  injectWorkspaceContext: false,
  maxNotesInContext: 20,
  maxSelectionLength: 2000,
  customCommandMac: "",
  customCommandLinux: "",
  customCommandWindows: "",
  useCustomCommand: false,
};

export const OPENCODE_VIEW_TYPE = "opencode-view";

const CUSTOM_COMMAND_PLATFORM_LABELS: Record<CustomCommandPlatform, string> = {
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
};

export function detectCurrentCustomCommandPlatform(): CustomCommandPlatform | null {
  switch (process.platform) {
    case "darwin":
      return "macos";
    case "linux":
      return "linux";
    case "win32":
      return "windows";
    default:
      return null;
  }
}

export function getCustomCommandForPlatform(
  settings: Pick<
    OpenCodeSettings,
    "customCommandMac" | "customCommandLinux" | "customCommandWindows"
  >,
  platform: CustomCommandPlatform | null = detectCurrentCustomCommandPlatform()
): string | null {
  switch (platform) {
    case "macos":
      return settings.customCommandMac;
    case "linux":
      return settings.customCommandLinux;
    case "windows":
      return settings.customCommandWindows;
    default:
      return null;
  }
}

export function getCustomCommandPlatformLabel(
  platform: CustomCommandPlatform | null
): string {
  return platform ? CUSTOM_COMMAND_PLATFORM_LABELS[platform] : "the current platform";
}

export function normalizeOpenCodeSettings(
  storedSettings: StoredOpenCodeSettings | null | undefined
): OpenCodeSettings {
  const mergedSettings: OpenCodeSettings = {
    ...DEFAULT_SETTINGS,
    ...(storedSettings ?? {}),
  };

  const legacyCustomCommand = storedSettings?.customCommand?.trim() ?? "";
  const hasPlatformSpecificCommand = [
    mergedSettings.customCommandMac,
    mergedSettings.customCommandLinux,
    mergedSettings.customCommandWindows,
  ].some((command) => command.trim().length > 0);

  if (legacyCustomCommand && !hasPlatformSpecificCommand) {
    mergedSettings.customCommandMac = storedSettings?.customCommand ?? "";
    mergedSettings.customCommandLinux = storedSettings?.customCommand ?? "";
    mergedSettings.customCommandWindows = storedSettings?.customCommand ?? "";
  }

  return mergedSettings;
}

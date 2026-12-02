// The app exposes this marker in its desktop webview. A plain browser can
// receive the same noMachine result as a desktop that lacks the local build.
export function isDesktopWindow(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function runnerFailureMessage(
  kind: string,
  plugin: string,
  fallback: string,
  browser = "Connect a machine to run this.",
): string {
  switch (kind) {
    case "noMachine":
      if (!isDesktopWindow()) return browser;
      // fall through: the desktop fallback also returns noMachine for a missing build
    case "runnerArtifactMismatch":
      return `This computer doesn’t have this server’s ${plugin} build. Install it in Settings → Plugins.`;
    case "machineOffline":
    case "machineLost":
      return "The Runner on this computer isn’t reachable. Reopen Tokamaq.";
    case "machineForbidden":
      return "You don’t have access to this Runner. Choose another machine.";
    case "machineLimit":
      return "This computer’s Runner is busy. Try again in a moment.";
    case "runnerCapabilityUnavailable":
      return "This Runner can’t run this action. Reopen Tokamaq to connect its Runner.";
    default:
      return `${fallback} (${kind})`;
  }
}

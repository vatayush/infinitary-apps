import { join } from "node:path";
import { remoteAllowed } from "@shared/remoteAccess";
import type { CoreEventSink } from "../events";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import type { StandIns } from "../standIns";
import { BrowserPushes } from "./browserPushes";
import { HomeBrowserDoor } from "./homeBrowserDoor";
import { tailscaleAppCommand } from "./tailscaleApp";

/**
 * The browsers the captain pairs (docs/browser-door.md): a window that is a
 * view as any other, kept apart from the devices, whose list it never joins.
 */
export function startPairedBrowsers(input: {
  userData: string;
  packaged: boolean;
  standIns: StandIns;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe" | "remoteAccessSignal">;
  localYes: { holds(id: string): boolean };
  computer: string | null;
  emit: CoreEventSink;
}) {
  const { standIns, policy, emit } = input;
  const windowsAllowed = () => remoteAllowed(policy.current().effective, "computer-windows");
  const pairedBrowsers = new HomeBrowserDoor({
    dir: join(input.userData, "browsers"),
    computer: input.computer,
    tailscaleCommand: tailscaleAppCommand(input.packaged, process.env),
    ...(standIns.browserDoorPort !== undefined ? { port: standIns.browserDoorPort } : {}),
    ...(standIns.browserPushService ? { pushService: standIns.browserPushService } : {}),
    allows: windowsAllowed,
    emit: (view) => emit("inf:browsers", view),
    onProblem: (text) => console.warn(`[browsers] ${text}`),
  });
  const browserPushes = new BrowserPushes({
    records: pairedBrowsers.pushes,
    // A browser that lost the yes at this computer reads no card on its page, so none is sent to it.
    allowed: (browserId) => windowsAllowed() && input.localYes.holds(browserId),
    signal: () => policy.remoteAccessSignal(["computer-windows"]),
    ...(standIns.browserPushService ? { standIn: standIns.browserPushService } : {}),
    onProblem: (text) => console.warn(`[browser push] ${text}`),
  });
  const stopPolicy = policy.subscribe(() => void pairedBrowsers.read());
  return {
    pairedBrowsers,
    browserPushes,
    /**
     * A removal changes the list at once and its file after; the quit and a home move wait for it,
     * so a removed browser never comes back paired.
     */
    stopPairedBrowsers: (): Promise<void> => {
      stopPolicy();
      browserPushes.close();
      const saved = pairedBrowsers.saved();
      pairedBrowsers.close();
      return saved;
    },
  };
}

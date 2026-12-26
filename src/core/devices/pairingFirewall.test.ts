import { join } from "node:path";
import { BROWSER_DOOR_PORT } from "@shared/browsers";
import { CONNECTION_PORT } from "@shared/connection";
import type { DeviceFirewall } from "@shared/devices";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DevicePairing } from "./pairing";
import type { BrowserDoorPort } from "./pairingAddresses";

/**
 * When a Linux home looks at its firewall at the browser door's port
 * (docs/devices.md, "A home's firewall"): a paired browser's link timed out
 * with nothing said, a gap found while the browser door was built. The door
 * serves other devices only while a browser is paired or a link is open, so
 * the look follows it rather than the ten seconds one look holds.
 */

const made: DevicePairing[] = [];
afterEach(() => {
  for (const pairing of made.splice(0)) pairing.dispose();
});

/** The browser door as pairing follows it, which the test starts and stops serving other devices. */
function browserDoor() {
  const listeners = new Set<() => void>();
  let port: number | null = null;
  return {
    door: {
      portElsewhere: () => port,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies BrowserDoorPort,
    serves(next: number | null) {
      port = next;
      for (const listener of listeners) listener();
    },
  };
}

/** A home whose firewalld lets in the ports in `open`, on a clock that stands still. */
function homeLettingIn(open: readonly number[], held?: Promise<void>) {
  const looked: number[] = [];
  const at = async (port: number): Promise<DeviceFirewall | null> => {
    looked.push(port);
    await held;
    return open.includes(port) ? null : { name: "firewalld", port };
  };
  const pairing = new DevicePairing({
    dir: join(scratchDir("infinitary-pairing-firewall-"), "devices"),
    now: () => 5_000_000,
    schedule: () => () => {},
    interfaces: () => ({}),
    ownUid: 501,
    onProblem: () => {},
    firewall: () => at(CONNECTION_PORT),
    browserFirewall: at,
  });
  made.push(pairing);
  const { door, serves } = browserDoor();
  pairing.offerBrowserDoor(door);
  return { pairing, serves, looked };
}

it("names the door's port as the door starts serving other devices, and drops it as it stops", async () => {
  const { pairing, serves, looked } = homeLettingIn([CONNECTION_PORT]);
  expect((await pairing.addressesAfterLook()).browserFirewall).toBeUndefined();
  // A door that serves this computer alone is nothing a firewall could keep anyone out of.
  expect(looked).toEqual([47623]);

  let heard = 0;
  pairing.subscribe(() => {
    heard += 1;
  });
  serves(BROWSER_DOOR_PORT);
  await pairing.checkFirewall();
  expect(pairing.addresses()).toMatchObject({
    browserFirewall: { name: "firewalld", port: 47624 },
  });
  expect(pairing.addresses().firewall).toBeUndefined();
  expect(heard).toBe(1);

  serves(null);
  await pairing.checkFirewall();
  expect(pairing.addresses().browserFirewall).toBeUndefined();
  expect(heard).toBe(2);
  expect(looked).toEqual([47623, 47623, 47624, 47623]);
});

it("looks again when the door starts serving during a look that began before it", async () => {
  let finish = () => {};
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { pairing, serves } = homeLettingIn([], held);
  const before = pairing.checkFirewall();
  serves(BROWSER_DOOR_PORT);
  const after = pairing.checkFirewall();
  finish();
  await before;
  await after;
  expect(pairing.addresses()).toMatchObject({
    firewall: { name: "firewalld", port: 47623 },
    browserFirewall: { name: "firewalld", port: 47624 },
  });
});

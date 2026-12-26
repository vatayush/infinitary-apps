import type { BrowserContext, CDPSession, Page, Worker } from "@playwright/test";
import { expect } from "@playwright/test";
import type { BrowserPushSubscription } from "@shared/browserPush";

/**
 * What a journey stands in for in a paired browser's notifications
 * (docs/browser-door.md, "Notifications"). Headless Chromium has no push
 * service and no person to ask, so the page's two questions to the browser
 * are answered here: may this page notify, and where is it pushed to. The
 * page, its worker, the door and the computer's sender are the real ones.
 */

/**
 * Answers this context's pages as a browser whose person has not chosen yet,
 * says yes when the page asks, and subscribes at the stand-in push service.
 */
export async function standInBrowserPush(
  context: BrowserContext,
  origin: string,
  subscription: BrowserPushSubscription,
): Promise<void> {
  // What the worker needs to show anything; the page still reads the person's choice below.
  await context.grantPermissions(["notifications"], { origin });
  await context.addInitScript((given) => {
    const CHOSE = "test-notifications-allowed";
    const KEY = "test-push-key";
    Object.defineProperty(Notification, "permission", {
      get: () => (localStorage.getItem(CHOSE) ? "granted" : "default"),
    });
    Notification.requestPermission = async () => {
      localStorage.setItem(CHOSE, "1");
      return "granted";
    };
    const bytes = (text: string) =>
      Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (each) =>
        each.charCodeAt(0),
      ).buffer;
    const held = () => {
      const key = localStorage.getItem(KEY);
      if (!key) return null;
      return {
        endpoint: given.endpoint,
        options: { userVisibleOnly: true, applicationServerKey: bytes(key) },
        getKey: (name: "p256dh" | "auth") => bytes(given[name]),
        unsubscribe: async () => {
          localStorage.removeItem(KEY);
          return true;
        },
      } as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async () => held();
    PushManager.prototype.subscribe = async (options) => {
      localStorage.setItem(KEY, String(options?.applicationServerKey));
      return held() as PushSubscription;
    };
  }, subscription);
}

/** Hands pushes to the page's own worker as the browser does, from a page that is not the first mate's. */
export async function workerPushes(beside: Page, origin: string) {
  const cdp: CDPSession = await beside.context().newCDPSession(beside);
  const registrations = new Map<string, string>();
  cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations: updated }) => {
    for (const each of updated)
      if (each.isDeleted) registrations.delete(each.registrationId);
      else registrations.set(each.registrationId, each.scopeURL);
  });
  await cdp.send("ServiceWorker.enable");
  return {
    registrations: () => [...registrations.values()].filter((scope) => scope === `${origin}/`),
    async deliver(plain: unknown): Promise<void> {
      await expect.poll(() => registrations.size).toBe(1);
      const [registrationId = ""] = registrations.keys();
      const data = JSON.stringify(plain);
      await cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data });
    },
  };
}

type Shown = { title: string; body: string; tag: string };

/** The notifications the browser is showing for the page, as its worker reads them. */
export function shownNotifications(worker: Worker): Promise<Shown[]> {
  return worker.evaluate(async () => {
    const scope = globalThis as unknown as { registration: ServiceWorkerRegistration };
    const shown = await scope.registration.getNotifications();
    return shown.map(({ title, body, tag }) => ({ title, body, tag }));
  });
}

/**
 * Presses the notification whose first line names `card`. A browser lets a worker open or
 * raise a tab only inside a real press, which no headless browser has, so the
 * tab the worker asks for is answered back: the address of a new one, or null
 * when it raised an open one.
 */
export function pressNotification(worker: Worker, card: string): Promise<string | null> {
  return worker.evaluate(async (wanted) => {
    const scope = globalThis as unknown as {
      registration: ServiceWorkerRegistration;
      clients: { openWindow(url: string): Promise<unknown> };
      WindowClient: { prototype: { focus(): Promise<unknown> } };
      NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
      dispatchEvent(event: Event): boolean;
    };
    const pressed = (await scope.registration.getNotifications()).find(
      (each) => each.body.split("\n")[0] === wanted,
    );
    if (!pressed) throw new Error(`no notification names ${wanted}`);
    return await new Promise<string | null>((asked) => {
      scope.clients.openWindow = async (url) => {
        asked(url);
        return null;
      };
      scope.WindowClient.prototype.focus = async function focus() {
        asked(null);
        return this;
      };
      scope.dispatchEvent(
        new scope.NotificationEvent("notificationclick", { notification: pressed }),
      );
    });
  }, card);
}

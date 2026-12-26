import type { Scenario } from "../mockProvider";

/**
 * Marker prompts for `tests/e2e/browser-door-notifications.spec.ts`: the
 * first mate shows a card named by the prompt's own last words, so a spec can
 * have as many cards as it needs come while a browser is open, closed or removed.
 */
const PUSHED_CARD_PROMPT = "show me the harbour card called ";

export const pushedCardPrompt = (title: string) => `${PUSHED_CARD_PROMPT}${title}.`;

/** The card's first line, which a notification shows under its title. */
export const PUSHED_CARD_LINE = "The east harbour has room on Friday.";

export function pushedCards(): Scenario {
  return () =>
    ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
      if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
      const at = latestUserTail.lastIndexOf(PUSHED_CARD_PROMPT);
      if (at < 0) return undefined;
      const title = latestUserTail.slice(at + PUSHED_CARD_PROMPT.length).split(".")[0] ?? "";
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: title.toLowerCase().replaceAll(" ", "-"),
              title,
              body: `<p>${PUSHED_CARD_LINE}</p><p>The west one is full until Sunday.</p>`,
              actions: [],
            },
          },
        ],
      };
    };
}

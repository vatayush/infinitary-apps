import { must, say, scenario } from "../../../tests/helpers/proofSay";
import { GUARD, PRIVACY, plannerWithPlanCard } from "../../../tests/helpers/planCards";
/**
 * The host's Start and task board buttons as `HostOps` runs them
 * (docs/task-board.md): a Start that goes through the first mate first, the
 * task board's queue, the record's Drop task and Continue run, and every
 * task card click written to the history as the captain's.
 * Each case drives a real CrewSupervisor through the crew harness
 * (tests/helpers/crewHarness.ts) and reads what it answers, the cards and the record.
 */

import type { Card } from "@shared/cards";
import { queueStartedBacklogRefusal } from "@shared/taskQueue";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { firstmateCard } from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { TaskGate } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";
import { CLOSE_AS_DONE_PRESS } from "./doneClose";
import { IDLE_NUDGE_TEXT } from "./idleWakes";

fakeCrewTimersEachTest();


// ---- the live proof ----
describe("the live proof", () => {
  it("pause-start", async () => {
    let cannot: string | undefined;
    const paused = (ctx: ReturnType<typeof setup>) =>
      ctx.supervisor.setFirstmateHooks({
        notifyOp: (wake, origin, ref) => ctx.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
        firstmateCannotAnswer: () => cannot,
        retryConverse: vi.fn(),
      });
    scenario("pause-start", "Start pressed just before the first mate pauses");
    const ctx = setup(fakeCrewmate());
    paused(ctx);
    const task = ctx.supervisor.intake.plan({ title: "Fix the test", intent: intentOf("fix it") });
    const state = () => [ctx.tasks.get(task.id)?.status, ctx.tasks.starts.startAttemptOf(task.id)?.phase ?? null];
    ctx.supervisor.hostOps.runTaskOp(task.id, "start-task");
    must("after Start, asked of the first mate", state(), ["open", "preparing"]);
    for (let n = 0; n < 3; n += 1) {
      ctx.supervisor.reconcileCutOffs();
      await tick();
    }
    must("three ticks while the first mate is only busy", state(), ["open", "preparing"]);
    cannot = "your first mate is paused";
    say("  the first mate pauses");
    ctx.supervisor.reconcileCutOffs();
    await tick();
    must("one tick later, still paused", state(), ["active", null]);
    must("the question left the first mate's lane", ctx.inbox.allFor(FIRSTMATE_RECIPIENT).length, 0);
    say(`      its history: ${ctx.tasks.timeline(task.id).map((e) => e.text).join(" | ")}`);

    scenario("pause-start", "a saved plan's build, whose plan has parts to file first");
    cannot = undefined;
    const h = await plannerWithPlanCard({ parts: [PRIVACY, GUARD], required_actions: [] });
    h.supervisor.cardActions.act(h.plan.id, "defer");
    await tick();
    const build = h.supervisor.intake.plan({
      title: "Build the saved plan: Gemini sign-in",
      intent: intentOf("plan a Google sign-in for Gemini plans"),
      shape: { kind: "implement", basis: h.taskId },
    });
    paused(h as never);
    h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
    h.supervisor.hostOps.runTaskOp(build.id, "start-task");
    const waits = () => [h.tasks.get(build.id)?.status, h.tasks.starts.startAttemptOf(build.id)?.phase ?? null, h.inbox.allFor(FIRSTMATE_RECIPIENT).length];
    must("after Start", waits(), ["open", "preparing", 1]);
    cannot = "your first mate is paused";
    for (let n = 0; n < 3; n += 1) {
      h.supervisor.reconcileCutOffs();
      await tick();
    }
    must("three ticks into the pause it still waits", waits(), ["open", "preparing", 1]);
  }, 60_000);
});

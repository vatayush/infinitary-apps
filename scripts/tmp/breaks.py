"""Breaks one rule at a time in a throwaway copy and shows the guarding test fail; the copy's tests pass unbroken first."""
import subprocess,sys,os,json,time
MODE,C,OUT=sys.argv[1:4]
O="src/core/orchestrator/"; IT=O+"firstmateAgent.interrupt.test.ts"; BT=O+"firstmateInterrupt.bounded.test.ts"; NT=O+"firstmateInterrupt.integration.test.ts"
ST=O+"hostOps.start.test.ts"; WT="src/core/session/bounds.test.ts"; CT="src/core/call/calls.test.ts"
L=O+"firstmateLane.ts"; D=O+"answerDeliveryCheck.ts"; SE=O+"firstmateSeat.ts"
B="src/core/session/bounds.ts"; S=O+"firstmateStop.ts"; P=O+"seatOpening.ts"; A=O+"firstmateAgent.ts"; CW=O+"commandWaits.ts"; SS=O+"firstmateSteers.ts"
CL="src/core/claude/claudeRollingSession.ts"
B_=[
("a stopped prompt is never settled",B,"    this.settlePrompt?.();\n","",[(WT,"settles a prompt whose backend ignores"),(IT,"a turn that will not stop"),(NT,"on Pi")]),
("a backend that answered its stop is let go anyway",B,'    if (outcome === "ended") return;\n',"",[(WT,"lets nothing go when")]),
("a closed session's open prompt is no longer watched",B,"const closed = () => watch.sessionClosed(drop);","const closed = drop;",[(WT,"still watches a session that closed")]),
("the turn's close does not know of the interrupt",A,"const run = this.turn.interrupted;","const run = undefined;",[(IT,"ends at once when the session answers"),(IT,"waits, marked Interrupted"),(IT,"counts no failure")]),
("a purge-safe session is not remembered for the stop",S,"    this.turnSession = session;\n","",[(IT,"ends when its session closed")]),
("a stopped opening still attaches",P,"        opening.over = true;\n","",[(IT,"ends on a press, and what opens later")]),
("an opening has no limit",P,'setTimeout(() => opening.stop("late"), OPENING_LIMIT_MS)',"setTimeout(() => {}, OPENING_LIMIT_MS)",[(IT,"after 5 minutes with no press")]),
("the held row forgets what ran",S,"facts: { ...facts, interrupted: run }","facts: { ...facts }",[(IT,"still waits after a restart")]),
("Try again answers for any message",S,"if (this.host.disposed() || !run) return false;","if (this.host.disposed()) return false;",[(IT,"is served by no Try again")]),
("the next turn is not told",S,"settings.setFirstmateInterrupted(run);","",[(IT,"opens with who interrupted")]),
("a background update is dropped",S,"      inbox.reparkUndelivered(rest.filter((row) => !told.includes(row)).map((row) => row.id));\n","      inbox.ack(rest.map((row) => row.id));\n",[(IT,"serves a background update")]),
("an unread message is held as if read",SS,"(askId && read.has(askId) ? rows.read : rows.unread).push(row);","(askId ? rows.read : rows.unread).push(row);",[(IT,"serves a message the turn never read"),(BT,"runs no command twice")]),
("a limit ends the turn by itself",B,"void this.session.abort(failure);","void this.session.abort(failure);\n    this.session.letGoNow?.();",[(IT,"never happens by itself")]),
("a late press ends the next turn",S,'    if (this.turnId !== id) return "over";\n',"",[(IT,"leaves a slow turn alone")]),
("a fault at the turn's end does not free it",A,"this.stop.freeTurn(threw ||","void (threw ||",[(IT,"never holds the first mate after a turn that ended"),(IT,"never holds the first mate after an interrupted turn")]),
("a stopped session's calls still run",CW,"if (over()) throw new Error(INTERRUPTED_CALL_REFUSAL);","",[(BT,"runs no command twice")]),
("the Claude client is not closed when let go",CL,"    if (this.isStreaming()) this.abandon();\n    if (this.connection) this.close(this.connection, true);\n","",[(NT,"ends a Claude client")]),
("a start asked just before a pause waits for its end",O+"hostOps.ts","if (!cannot || row.deliveredAt !== null) continue;","continue;",[(ST,"first mate pauses before reading it")]),
("a turn served alone is not told",L,"[...told, alone]","[alone]",[(IT,"is told on a card's choice"),(IT,"is told on the one retry"),(IT,"is told on a command's answer")]),
("the stopped command's answer takes the message up",D,"return waiting.filter((ask) => !setAside.includes(ask.id));","return waiting;",[(IT,"leaves the message it was asked for waiting")]),
("a purge does not wait for what a stop let go of",SE,"    await this.opening.quiet();\n","",[(IT,"waits for the interrupted session's last write"),(IT,"waits for a stopped opening's last write")]),
("a purge waits for ever",P,"await Promise.race([Promise.all(this.leftRunning), late]);","await Promise.all(this.leftRunning);",[(IT,"goes on without an opening that never ends")]),
("a failed close forgets the messages sent into the turn",S,"const { on, rest } = this.takeWords(served);","const { on, rest } = this.takeWords(served);\n      this.host.steers.leftInterrupted(this.host.turn.read);",[(IT,"never holds the first mate after an interrupted turn")]),
("a failed close serves the stopped message at once",S,"              this.holdForTryAgain(on, run);\n","",[(IT,"never holds the first mate after an interrupted turn")]),
("a call hears Interrupted as the answer","src/core/call/calls.ts","event.askId && event.interrupted)","event.askId && false)",[(CT,"tells the voice an interrupted request")]),
("the line lowers the turn's effort",L,"batch.filter((row) => !tellsLastStop(row))","batch",[(IT,"waits, marked Interrupted, until Try again"),(IT,"leaves a card's choice")]),
("the line counts as a source",O+"turnSources.ts",' || tellsLastStop(row)) return undefined',') return undefined',[(IT,"leaves a card's choice")]),
("the turn's limit leaves the line out",L,"turnRows(first,","turnRows(rows,",[(IT,"is told in the turn the updates start"),(IT,"is told in the turn a live message starts")]),
("a purge reads what was let go of as it begins",SE,"      this.cutting,\n    ]);\n    // After the others: a press during the purge lets go of the opening only then.\n    await this.opening.quiet();\n","      this.cutting,\n      this.opening.quiet(),\n    ]);\n",[(IT,"stops during the purge")]),
]
NEW=[IT,BT,NT,WT,ST,CT]
def run(files,names):
    q=["-t","|".join(names)] if names else []
    r=subprocess.run(["node",C+"/node_modules/vitest/vitest.mjs","run",*files,*q,"--retry=0","--reporter=json","--outputFile="+C+"/out.json"],cwd=C,capture_output=True,text=True)
    try: j=json.load(open(C+"/out.json")); os.remove(C+"/out.json")
    except Exception: return [],(r.stderr or r.stdout)[-1500:]
    return [(a["fullName"],a["status"],(a["failureMessages"] or [""])[0].split("\n")[0][:300]) for x in j["testResults"] for a in x["assertionResults"] if a["status"] in("passed","failed")],"".join(x.get("message","")[:800] for x in j["testResults"])
out=open(OUT,"w"); say=lambda *a:(print(*a,flush=True),out.write(" ".join(map(str,a))+"\n"),out.flush())
bad=0
for n in range(10 if MODE=="rounds" else 0):
    rs,err=run(NEW,[]); f=[r for r in rs if r[1]=="failed"]; bad+=bool(f) or not rs
    say("ROUND",n+1,"passed",len(rs)-len(f),"failed",len(f),err if not rs else "")
    for r in f: say("  FAILED",r[0],r[2])
    if f or not rs: break
for n,p,a,b,ts in (B_[int(MODE[-1])-1::3] if MODE.startswith("breaks") else []):
    o=open(C+"/"+p).read()
    if a not in o: say("SKIPPED",n,"pattern missing"); bad+=1; continue
    open(C+"/"+p,"w").write(o.replace(a,b))
    try:
        rs,err=run(sorted({f for f,_ in ts}),[t for _,t in ts])
        for f,t in ts:
            hit=[r for r in rs if t in r[0]]; no=[r for r in hit if r[1]=="failed"]; bad+=not no
            say("BROKEN:",n,"|",t,"|",f"fails as it should ({len(no)} of {len(hit)})" if no else f"PROBLEM ({len(hit)} ran) "+err,"|",no[0][2] if no else "")
    finally: open(C+"/"+p,"w").write(o)
say("problems:",bad); sys.exit(bool(bad))

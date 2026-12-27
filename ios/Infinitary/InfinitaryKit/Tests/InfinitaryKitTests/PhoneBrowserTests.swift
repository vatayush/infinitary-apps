import Foundation
import Testing
@testable import InfinitaryKit

/// A task's browser on the phone (outside request #1382: sign in to a site from the phone alone, then give control back;
/// docs/ios.md, "A task's browser"). The captain's answer on its plan: "Ask for Face ID, a fingerprint or the passcode
/// each time". Android's twin is `PhoneBrowserTest`.
@MainActor @Suite struct PhoneBrowserTests {
    /// A computer that answers yes to everything and keeps what it was asked, in order.
    final class Computer: PhoneBrowserLink {
        var showsBrowsers = true
        var homeName = "Mac mini"
        var detail: PhoneJSON = .null
        var asked: [String] = []
        var answer: PhoneJSON = .object(["ok": .bool(true)])
        var inputs: [[String: Any]] = []
        func browserDetail(_ task: String) async throws -> PhoneJSON { detail }
        func watchBrowser(_ task: String, everyMs: Int, still: Bool) async throws { asked.append("watch") }
        func unwatchBrowser(_ task: String) async throws { asked.append("unwatch") }
        func sizeBrowser(_ task: String, _ room: (width: Int, height: Int)?) async throws {
            asked.append(room.map { "size \($0.width)x\($0.height)" } ?? "size own")
        }
        func sendToBrowser(_ task: String, _ input: [String: Any]) async throws -> PhoneJSON { asked.append("input"); inputs.append(input); return answer }
        func takeBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle) async throws -> PhoneJSON { asked.append("take \(handle.session) \(handle.generation)"); return answer }
        func returnBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, _ answer: [String: Any]) async throws -> PhoneJSON {
            asked.append("return \(answer.keys.sorted().joined(separator: ","))"); returned = answer
            return self.answer
        }
        var returned: [String: Any] = [:]
        func answerBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, ask: Int, _ answer: String) async throws -> PhoneJSON { asked.append("answer \(ask) \(answer)"); return self.answer }
        func stopBrowser(_ task: String) async throws -> PhoneJSON { asked.append("stop"); return answer }
        func reopenBrowser(_ task: String) async throws -> PhoneJSON { asked.append("reopen"); return answer }
    }

    private func fact(_ control: String?, _ more: [String: PhoneJSON] = [:]) -> PhoneJSON {
        var fields: [String: PhoneJSON] = [
            "state": .string("open"), "session": .string("s1"), "generation": .number(1), "page": .number(1),
            "site": .string("accounts.example.com"), "url": .string("https://accounts.example.com/sign-in"),
        ]
        if let control { fields["control"] = .string(control) }
        for (key, value) in more { fields[key] = value }
        return .object(["browser": .object(fields)])
    }
    private func shown(_ computer: Computer, _ answers: @escaping () -> PhoneBrowserGate.Answer = { .yes }) async -> PhoneBrowserPage {
        let page = PhoneBrowserPage(taskID: "t1", link: computer, gate: PhoneBrowserGate { answers() })
        await page.show("screen")
        return page
    }
    /// What the page sent itself, once each send it started has run.
    private func settled() async { for _ in 0..<50 { await Task.yield() } }

    // MARK: Who may take and who may type

    /// The rule: nothing that takes a page is sent before the person confirms on the phone, and one yes covers one take.
    /// Every order of five presses, each answered yes, no or with no lock set.
    @Test func nothingTakesAPageWithoutAFreshConfirmation() async throws {
        for order in 0..<243 {
            let answers = (0..<5).map { place in [PhoneBrowserGate.Answer.yes, .no, .noLock][order / [1, 3, 9, 27, 81][place] % 3] }
            let computer = Computer()
            computer.detail = fact("waiting")
            var asks = 0
            let page = await shown(computer) { asks += 1; return answers[asks - 1] }
            for (at, answer) in answers.enumerated() {
                let before = computer.asked.filter { $0.hasPrefix("take") }.count
                await page.takeControl()
                #expect(asks == at + 1, "each press asks once: \(answers)")
                let sent = computer.asked.filter { $0.hasPrefix("take") }.count - before
                #expect(sent == (answer == .yes ? 1 : 0), "press \(at) of \(answers)")
                switch answer {
                case .yes: #expect(page.refusal == nil)
                case .no: #expect(page.refusal == "Not confirmed. The browser stays as it was.")
                case .noLock: #expect(page.refusal == "Set a passcode on this phone or tablet before you take control of a task's browser.")
                }
            }
        }
    }

    /// The rule: the person's touches, keys, addresses and answers reach a page only while they hold it and look at it.
    @Test func onlyAHeldPageOnTheScreenTakesInput() async throws {
        let held = fact("captain", ["ask": .object(["id": .number(4), "kind": .string("camera")])])
        let states: [(String, PhoneJSON, Bool)] = [
            ("held", held, true), ("crewmate", fact(nil), false), ("waiting", fact("waiting"), false), ("taking", fact("taking"), false),
            ("stopped", .object(["browser": .object(["state": .string("stopped"), "stopped": .string("captain")])]), false),
            ("none", .object([:]), false),
        ]
        for (name, detail, holds) in states {
            for looking in [true, false] {
                for way in 0..<7 {
                    let computer = Computer()
                    computer.detail = detail
                    let page = await shown(computer)
                    if !looking { await page.hide("screen") }
                    computer.asked = []
                    switch way {
                    case 0: page.send(PhoneBrowserInput.tap((x: 10, y: 10)))
                    case 1: page.send(PhoneBrowserInput.typed("secret"))
                    case 2: page.scroll((x: 10, y: 10), x: 0, y: 40)
                    case 3: await page.open("example.com")
                    case 4: await page.move(PhoneBrowserInput.go("back"))
                    case 5: await page.answerDialog(1, accept: true, text: nil)
                    default: await page.answer(4, "allow")
                    }
                    await settled()
                    let reached = computer.asked.contains { $0 == "input" || $0.hasPrefix("answer") }
                    // An answer to a site's question needs the hold alone: its words stand beside the page, not on it.
                    #expect(reached == (holds && (looking || way == 6)), "\(name), looking \(looking), way \(way): \(computer.asked)")
                }
            }
        }
    }

    // MARK: Watching and giving back

    /// The plan: watching keeps the page's own size, control lays it out for the phone, and leaving the app keeps control.
    @Test func onlyAHeldPageIsLaidOutForThePhone() async throws {
        let computer = Computer()
        computer.detail = fact(nil)
        let page = await shown(computer)
        await page.fits(width: 390, height: 620)
        #expect(computer.asked == ["watch"])
        computer.detail = fact("captain")
        await page.refresh()
        #expect(computer.asked == ["watch", "size 390x620"])
        await page.hide("screen")
        #expect(computer.asked == ["watch", "size 390x620", "unwatch"])
        #expect(page.held && page.picture == nil)
        await page.show("screen")
        #expect(computer.asked == ["watch", "size 390x620", "unwatch", "watch", "size 390x620"])
        computer.detail = fact("waiting")
        await page.refresh()
        #expect(computer.asked.last == "size own")
    }

    /// The record's tab and the full screen share one page: the first to leave does not take the picture from the other.
    @Test func aPageStaysWatchedWhileAnyViewShowsIt() async throws {
        let computer = Computer()
        computer.detail = fact(nil)
        let page = await shown(computer)
        await page.show("tab")
        await page.hide("tab")
        #expect(!computer.asked.contains("unwatch"))
        await page.hide("screen")
        #expect(computer.asked.last == "unwatch")
        page.heard(PhoneBrowserPicture(taskID: "t1", jpeg: Data([1]), width: 390, height: 620, focus: .none, sharp: false))
        #expect(page.picture == nil, "a picture on its way as the page was hidden is not kept")
    }

    /// The return question's answers go with Return control: the site its rule is for, the rule, a hidden page and the
    /// words left in the request's field. A page the person's own press opened has no crewmate to answer.
    @Test func returningControlCarriesTheQuestionsAnswers() async throws {
        let computer = Computer()
        computer.detail = fact("captain", ["kept": .bool(true), "canHide": .bool(true), "keepAs": .string("example.com"), "rule": .string("ask")])
        let page = await shown(computer)
        #expect(!page.automatic, "a listed site starts from its own rule")
        page.automatic = true; page.hidePage = true
        #expect(await page.returnControl(words: "Signed in"))
        #expect(computer.returned["site"] as? String == "example.com")
        #expect(computer.returned["automatic"] as? Bool == true)
        #expect(computer.returned["hidePage"] as? Bool == true)
        #expect(computer.returned["words"] as? String == "Signed in")

        computer.detail = fact("captain", ["own": .bool(true), "kept": .bool(true)])
        await page.refresh()
        #expect(await page.returnControl(words: "Signed in"))
        #expect(computer.asked.last == "return ")
    }

    /// A tick to hide a page is for that page: another page, or a new hold, starts without it.
    @Test func hidingAPageDoesNotOutliveIt() async throws {
        let computer = Computer()
        computer.detail = fact("captain", ["canHide": .bool(true)])
        let page = await shown(computer)
        page.hidePage = true
        computer.detail = fact("captain", ["canHide": .bool(true), "url": .string("https://accounts.example.com/sign-in#code")])
        await page.refresh()
        #expect(page.hidePage, "an address's part after # is the same page")
        computer.detail = fact("captain", ["canHide": .bool(true), "url": .string("https://accounts.example.com/keys")])
        await page.refresh()
        #expect(!page.hidePage)
    }

    /// A computer without the pictures this phone paces is never asked for its browser, and the screen says to update it.
    @Test func anOlderComputerGetsTheUpdateWords() async throws {
        let computer = Computer()
        computer.showsBrowsers = false; computer.detail = fact("captain")
        let page = await shown(computer)
        page.send(PhoneBrowserInput.tap((x: 1, y: 1)))
        await page.takeControl()
        await settled()
        #expect(computer.asked.isEmpty)
        #expect(page.needsUpdate == "Update Infinitary on Mac mini to show this task's browser here.")
    }

    // MARK: Where a touch lands

    /// The rule: a touch on the drawn page is that same place on the page, at any zoom, move, room or keyboard, and a
    /// touch beside it is nowhere. 2,000 seeded cases; the drawn place is worked out here from the picture's corner.
    @Test func aTouchLandsWhereThePageIsDrawn() {
        var state: UInt64 = 1382
        func next(_ low: Double, _ high: Double) -> Double {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            return low + (high - low) * Double(state >> 33) / Double(UInt64(1) << 31)
        }
        for number in 0..<2000 {
            let pageWidth = next(320, 1600), pageHeight = next(240, 1200), roomWidth = next(320, 1100), roomHeight = next(240, 1100)
            var glass = PhoneBrowserGlass(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomWidth, roomHeight: roomHeight)
            for _ in 0..<Int(next(0, 6)) {
                switch Int(next(0, 4)) {
                case 0: glass.zoom(by: next(0.3, 3), aroundX: next(0, roomWidth), y: next(0, roomHeight))
                case 1: glass.pan(byX: next(-900, 900), y: next(-900, 900))
                case 2: glass.show(.init(x: next(0, pageWidth), y: next(0, pageHeight), width: 200, height: 30), above: next(0, roomHeight * 0.7))
                default: glass.resize(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomHeight, roomHeight: roomWidth)
                         glass.resize(pageWidth: pageWidth, pageHeight: pageHeight, roomWidth: roomWidth, roomHeight: roomHeight)
                }
            }
            let across = next(0, 1), down = next(0, 1)
            let touch = (x: glass.x + across * glass.width, y: glass.y + down * glass.height)
            let point = glass.point(atX: touch.x, y: touch.y)
            #expect(point != nil, "case \(number)")
            #expect(abs((point?.x ?? -1) - across * pageWidth) < 0.01 && abs((point?.y ?? -1) - down * pageHeight) < 0.01, "case \(number)")
            #expect(glass.point(atX: glass.x - 1, y: touch.y) == nil && glass.point(atX: touch.x, y: glass.y + glass.height + 1) == nil, "case \(number)")
            // The page is never dragged out of sight.
            #expect(glass.x < roomWidth && glass.x + glass.width > 0 && glass.y < roomHeight && glass.y + glass.height > 0, "case \(number)")
        }
    }

    /// The plan: the page keeps its size under the keyboard and its picture moves, so the field being typed in stays in sight.
    @Test func theFieldStaysAboveTheKeyboard() {
        var glass = PhoneBrowserGlass(pageWidth: 390, pageHeight: 700, roomWidth: 390, roomHeight: 700)
        glass.show(.init(x: 20, y: 600, width: 350, height: 44), above: 320)
        // The room above the keyboard is 380 tall, so the field's foot, 644 down the page, rests 12 above it.
        #expect(glass.y == -276 && glass.height == 700)
        glass.show(nil, above: 0)
        #expect(glass.y == 0)
    }

    // MARK: What a phone's keyboard sends

    /// Words go whole as the desktop's paste does, so a password's every character reaches the page; Return submits.
    @Test func typedWordsGoWholeAndReturnIsAKey() throws {
        let words = PhoneBrowserInput.typed("pä ss\"1")
        #expect(words.map { $0["type"] as? String } == ["down", "up"])
        #expect(words[0]["command"] as? String == "paste" && words[0]["clipboard"] as? String == "pä ss\"1")
        #expect(PhoneBrowserInput.typed("\n")[0]["key"] as? String == "Enter")
        #expect(PhoneBrowserInput.typed("")[safe: 0] == nil)
        let tap = PhoneBrowserInput.tap((x: 12, y: 30))
        #expect(tap.map { $0["type"] as? String } == ["move", "down", "up"])
    }

    // MARK: Words

    /// The desktop's words beside the page, for the states a sign-in meets.
    @Test func thePageSaysWhatTheDesktopSays() throws {
        func read(_ control: String?, _ more: [String: PhoneJSON]) throws -> PhoneBrowserFact { try #require(PhoneBrowserFact(fact(control, more)["browser"])) }
        let passkey = try read("captain", ["ask": .object(["id": .number(2), "kind": .string("passkey"), "allowed": .bool(false)])])
        let question = try #require(PhoneBrowserWords.question(passkey))
        #expect(!question.allows && question.declines, "a passkey needs Chrome's window on its computer")
        let camera = try read("captain", ["ask": .object(["id": .number(3), "kind": .string("camera")])])
        #expect(PhoneBrowserWords.question(camera)?.words == "accounts.example.com asks to use your camera.")
        #expect(PhoneBrowserWords.question(camera)?.allows == true)
        #expect(PhoneBrowserWords.question(try read("waiting", ["ask": .object(["id": .number(3), "kind": .string("camera")])])) == nil)
        let insecure = try read("captain", ["blocked": .string("insecure"), "url": .string("http://shop.example.com/")])
        #expect(insecure.httpOffer == "http://shop.example.com/")
        #expect(try read(nil, ["blocked": .string("insecure")]).httpOffer == nil)
        #expect(try read("captain", ["url": .string("http://shop.example.com/")]).notSecure)
        #expect(try !read("captain", ["url": .string("http://localhost:5173/")]).notSecure)
        let first = PhoneBrowserFact.Handle(session: "s1", generation: 1)
        #expect(PhoneBrowserWords.stale(insecure, from: first) == nil)
        #expect(PhoneBrowserWords.stale(insecure, from: .init(session: "s0", generation: 1)) == PhoneMessages.cardBrowserStaleRestarted())
        #expect(PhoneBrowserWords.stale(insecure, from: .init(session: "s1", generation: 0)) == PhoneMessages.cardBrowserStaleReplaced())
    }

    /// An address https did not answer keeps its words and its Open over http until the page moves on.
    @Test func aTypedAddressThatDidNotOpenSaysSoUntilThePageMoves() async throws {
        let computer = Computer()
        computer.detail = fact("captain")
        let page = await shown(computer)
        computer.answer = .object(["ok": .bool(false), "text": .string("shop.example.com did not answer over https."), "http": .bool(true)])
        await page.open(" shop.example.com ")
        #expect(page.overHttp == "shop.example.com" && page.refusal == "shop.example.com did not answer over https.")
        computer.detail = fact("captain", ["url": .string("https://shop.example.com/")])
        await page.refresh()
        #expect(page.overHttp == "shop.example.com")
        computer.detail = fact("captain", ["url": .string("https://accounts.example.com/other")])
        await page.refresh()
        #expect(page.overHttp == nil && page.refusal == nil)
    }
}

private extension Array { subscript(safe at: Int) -> Element? { indices.contains(at) ? self[at] : nil } }

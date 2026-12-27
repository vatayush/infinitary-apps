import XCTest

/// The browser part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// Outside request #1382, part phone-browser: a person with only their phone signs in to a site in a task's browser
    /// and gives it back. Data: a scripted crewmate's request on a local site that asks for an email, a password and a
    /// code, in the Google Chrome installed on the computer that runs the part (tests/helpers/phoneBrowser.ts).
    /// Completion: with no passcode or an unknown face nothing that takes the page reaches the computer; the page is
    /// laid out for the phone while the person holds it and at 1280 by 800 otherwise; the site was given the right
    /// words; pictures stop while the app is away and control stays; the crewmate is woken once by Return control; an
    /// older computer says to update.
    func testSignInFromTheTasksBrowser() async throws {
        try await launchJoined()
        let request = try await home("browser-request", budget: 120)
        let words = try (email: XCTUnwrap(request["email"] as? String), password: XCTUnwrap(request["password"] as? String),
                         code: XCTUnwrap(request["code"] as? String))
        let title = try XCTUnwrap(request["title"] as? String), back = try XCTUnwrap(request["back"] as? String)
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(title)
        let signIn = app.buttons["card-action-sign-in"]
        reveal(signIn)
        picture("browser-request")

        // No passcode, no face known: the phone refuses before anything is asked of the computer.
        tapOnPhone(signIn)
        XCTAssertTrue(app.staticTexts["Set a passcode on this phone or tablet before you take control of a task's browser."].waitForPresence(timeout: 10),
                      app.debugDescription)
        let refused = try await browserState()
        XCTAssertEqual(browserTakes(refused), 0, "\(refused)")
        XCTAssertEqual(refused["held"] as? Bool, false)

        _ = try await home("biometry-enroll")
        waitUntilEnabled(signIn)
        reveal(signIn); tapOnPhone(signIn, repeatDiscarded: false)
        // The system's own question the first time Face ID is used here.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let permitted = springboard.alerts.buttons["OK"]
        if permitted.waitForPresence(timeout: 5) { tapOnPhone(permitted, repeatDiscarded: false) }
        _ = try await home("face-in-view")
        let page = app.descendants(matching: .any).matching(identifier: "browser-page").firstMatch
        XCTAssertTrue(page.waitForPresence(timeout: 40), app.debugDescription)
        _ = try await home("face-away")
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(app.staticTexts["browser-hidden"].exists, app.debugDescription)

        // Held, the page has this phone's room, so a place on the page is that place on the picture.
        let laidOut = try await browserPage { self.fits($0, page.frame) }
        XCTAssertTrue(fits(laidOut, page.frame), "\(laidOut) for \(page.frame)")
        _ = waitForRedraw(page, from: nil)
        try await bothLooks("browser-held", app.staticTexts["browser-driver"])

        try await tapOnPage("email", page, laidOut)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        picture("browser-keyboard")
        app.typeText(words.email)
        _ = try await browserPage { $0["typed"] as? Int == words.email.count }
        // Hide keyboard puts the whole page back, and the next field brings its own keyboard.
        tapOnPhone(app.buttons["browser-keyboard"])
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), app.debugDescription)
        try await tapOnPage("password", page, laidOut)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        app.typeText(words.password)
        _ = try await browserPage { $0["typed"] as? Int == words.password.count }
        app.typeText("\n")
        let asksCode = try await browserPage { $0["path"] as? String == "/code" && self.box("code", $0) != nil }
        XCTAssertEqual(asksCode["path"] as? String, "/code", "\(asksCode)")
        try await tapOnPage("code", page, asksCode)
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        app.typeText(words.code)
        _ = try await browserPage { $0["typed"] as? Int == words.code.count }
        picture("browser-code")
        app.typeText("\n")
        let signedIn = try await browserPage { $0["path"] as? String == "/account" }
        XCTAssertEqual(signedIn["path"] as? String, "/account", "\(signedIn)")
        let heard = try await browserState()["signedIn"] as? [String: Any]
        for word in ["email", "password", "code"] { XCTAssertEqual(heard?[word] as? Bool, true, "The site was given the right \(word): \(heard ?? [:])") }
        XCTAssertEqual(heard?["tries"] as? Int, 1, "One sign-in reached the site")
        XCTAssertTrue(app.keyboards.firstMatch.waitForAbsence(timeout: 10), "No field, no keyboard")

        // One finger scrolls the page itself.
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            .press(forDuration: 0.05, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)))
        let scrolled = try await browserPage { ($0["scrolled"] as? Double ?? 0) > 100 }
        XCTAssertGreaterThan(scrolled["scrolled"] as? Double ?? 0, 100, "\(scrolled)")
        picture("browser-signed-in")

        // A typed address: by the site's name on a phone, by Command-L with an iPad's keyboard.
        if app.frame.width > 700 { try await pressPhoneKey("l", modifiers: .command, in: app) } else { tapOnPhone(app.buttons["browser-site"]) }
        let address = app.textFields["browser-address"]
        XCTAssertTrue(address.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(address, in: app)
        address.typeText("?berths=3\n")
        let opened = try await browserPage { $0["search"] as? String == "?berths=3" }
        XCTAssertEqual(opened["search"] as? String, "?berths=3", "\(opened)")

        // The app switcher's picture holds no page; nothing is sent to an app that is away, and control stays.
        XCUIDevice.shared.press(.home)
        let away = try await readPhoneUntil(20, read: { try await self.browserState() }, until: { $0["photographed"] as? Int == 0 })
        XCTAssertEqual(away["photographed"] as? Int, 0, "\(away)")
        XCTAssertEqual(away["held"] as? Bool, true, "\(away)")
        let floor = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
        floor.press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 1)
        picture("browser-app-switcher")
        app.activate()
        reach("Live", timeout: 30)
        let watched = try await readPhoneUntil(20, read: { try await self.browserState() }, until: { $0["photographed"] as? Int == 1 })
        XCTAssertEqual(watched["photographed"] as? Int, 1, "\(watched)")
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 10), app.debugDescription)

        // Return control asks what later tasks may do with the sign-in, then the request's card goes and one wake comes.
        tapOnPhone(app.buttons["browser-return"])
        XCTAssertTrue(app.staticTexts["browser-rule"].waitForPresence(timeout: 10), app.debugDescription)
        try await bothLooks("browser-return", app.staticTexts["browser-rule"])
        tapOnPhone(app.buttons["browser-rule-ask"])
        tapOnPhone(app.buttons["browser-return-confirm"])
        XCTAssertTrue(page.waitForAbsence(timeout: 20), app.debugDescription)
        let returned = try await readPhoneUntil(30, read: { try await self.browserState() }, until: { $0["wakes"] as? Int == 1 })
        XCTAssertEqual(returned["wakes"] as? Int, 1, "\(returned)")
        XCTAssertEqual(returned["held"] as? Bool, false, "\(returned)")
        XCTAssertEqual(returned["request"] as? Bool, false, "The request's card goes with Return control")

        // The crewmate's own card shows its page: watched at the size the crewmate works at.
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(back)
        let strip = app.buttons["card-browser"]
        reveal(strip)
        picture("browser-card-button")
        tapOnPhone(strip)
        XCTAssertTrue(app.buttons["browser-take"].waitForPresence(timeout: 20), app.debugDescription)
        let own = try await browserPage { $0["width"] as? Int == 1280 && $0["height"] as? Int == 800 }
        XCTAssertEqual([own["width"] as? Int, own["height"] as? Int], [1280, 800], "\(own)")
        _ = waitForRedraw(page, from: nil)
        picture("browser-watching")

        // Each take asks again: a face the phone does not know takes nothing.
        let before = browserTakes(try await browserState())
        tapOnPhone(app.buttons["browser-take"], repeatDiscarded: false)
        _ = try await home("face-unknown")
        let cancel = springboard.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForPresence(timeout: 15), springboard.debugDescription)
        picture("browser-face-unknown")
        tapOnPhone(cancel, repeatDiscarded: false)
        XCTAssertTrue(app.staticTexts["Not confirmed. The browser stays as it was."].waitForPresence(timeout: 15), app.debugDescription)
        let kept = try await browserState()
        XCTAssertEqual(browserTakes(kept), before, "\(kept)")
        XCTAssertEqual(kept["held"] as? Bool, false, "\(kept)")
        tapOnPhone(app.buttons["browser-close"])
        XCTAssertTrue(page.waitForAbsence(timeout: 10), app.debugDescription)

        // The task's record has the page too, from its Browser tab.
        tapOnPhone(app.buttons["card-task-key"])
        let tab = app.buttons["record-tab-browser"]
        XCTAssertTrue(tab.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(tab)
        XCTAssertTrue(app.buttons["browser-tab-page"].waitForPresence(timeout: 20), app.debugDescription)
        _ = waitForRedraw(app.buttons["browser-tab-page"], from: nil)
        try await bothLooks("browser-record-tab", app.staticTexts["browser-driver"])

        // A computer without this change says what to update, in the page's place.
        _ = try await home("browser-older-home")
        XCTAssertTrue(app.staticTexts["Update Infinitary on Test Mac mini to show this task's browser here."].waitForPresence(timeout: 40),
                      app.debugDescription)
        picture("browser-older-computer")
    }

    /// The site stays light under either look, so `appearances`, which reads the whole screen, never sees it dark: the
    /// app's own words over the page say which look is drawn.
    private func bothLooks(_ name: String, _ words: XCUIElement) async throws {
        let light = waitForRedraw(words, from: nil)
        picture(name)
        _ = try await home("display-dark", budget: displayBudget)
        app.activate()
        let dark = waitForRedraw(words, from: light)
        picture(name + "-dark")
        _ = try await home("display-light", budget: displayBudget)
        app.activate()
        _ = waitForRedraw(words, from: dark)
    }

    private func browserState() async throws -> [String: Any] { try await home("browser-state", method: "GET") }

    /// What the page says of itself once `until` holds, or its last answer.
    private func browserPage(until: ([String: Any]) -> Bool) async throws -> [String: Any] {
        try await readPhoneUntil(20, read: { try await self.browserState()["page"] as? [String: Any] ?? [:] }, until: until)
    }

    /// The asks that take a page: a card's press and Take control.
    private func browserTakes(_ state: [String: Any]) -> Int {
        (state["calls"] as? [String] ?? []).filter { ["inf:cards:act", "inf:browser:take"].contains($0) }.count
    }

    private func fits(_ page: [String: Any], _ frame: CGRect) -> Bool {
        guard let width = page["width"] as? Double, let height = page["height"] as? Double else { return false }
        return abs(width - frame.width) <= 1 && abs(height - frame.height) <= 1
    }

    private func box(_ id: String, _ page: [String: Any]) -> CGPoint? {
        guard let box = (page["boxes"] as? [String: Any])?[id] as? [String: Double], let x = box["x"], let y = box["y"] else { return nil }
        return CGPoint(x: x, y: y)
    }

    /// A finger on the picture where the page's own control stands.
    private func tapOnPage(_ id: String, _ page: XCUIElement, _ reading: [String: Any]) async throws {
        let at = try XCTUnwrap(box(id, reading), "\(id) is on the page: \(reading)")
        tapOnPhone(page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.x, dy: at.y)))
        let focused = try await browserPage { $0["focus"] as? String == id }
        XCTAssertEqual(focused["focus"] as? String, id, "The tap reached the page's \(id): \(focused)")
    }
}

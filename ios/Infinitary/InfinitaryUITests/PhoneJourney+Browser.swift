import XCTest

extension PhoneJourney {
    func testSignInFromTheTasksBrowser() async throws {
        try await launchJoined()
        let request = try await home("browser-request", budget: 120)
        let title = try XCTUnwrap(request["title"] as? String)
        XCTAssertTrue(app.staticTexts["card-title"].waitForPresence(timeout: 20), app.debugDescription)
        showCard(title)
        let signIn = app.buttons["card-action-sign-in"]
        reveal(signIn)
        picture("before-request")
        tapOnPhone(app.buttons["card-task-key"])
        XCTAssertTrue(app.buttons["record-tab-crewmate"].waitForPresence(timeout: 10) || app.buttons["record-tab-details"].exists, app.debugDescription)
        try await Task.sleep(for: .seconds(1))
        picture("before-record")
    }
}

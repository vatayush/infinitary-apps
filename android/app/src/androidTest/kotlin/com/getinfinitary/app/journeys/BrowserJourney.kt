package com.getinfinitary.app.journeys

import android.graphics.Point
import android.graphics.Rect
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inspector.WindowInspector
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/**
 * The `browser` part (scripts/android-test-plan.ts), what the iPhone's `testSignInFromTheTasksBrowser` checks (outside
 * request #1382, part phone-browser): a person with only their phone signs in to a site in a task's browser and gives it
 * back.
 *
 * Data: a scripted crewmate's request on a local site that asks for an email, a password and a code, in the Google Chrome
 * installed on the computer that runs the part (tests/helpers/phoneBrowser.ts); the emulator's screen lock PIN stands in
 * for a person's. Completion: with no screen lock, or a question backed out of, nothing that takes the page reaches the
 * computer; the page is laid out for the phone while the person holds it and at 1280 by 800 otherwise; the site was given
 * the right words; pictures stop while the app is away and control stays; the crewmate is woken once by Return control;
 * an older computer says to update.
 */
@RunWith(AndroidJUnit4::class)
class BrowserJourney : SecretsJourney() {
    @Test fun signInFromTheTasksBrowser() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val request = home("browser-request")
        val title = request.getString("title")
        val back = request.getString("back")
        showDrawnCard(title)
        onCard(title, SIGN_IN)
        waitUntilEnabled(By.res(SIGN_IN), "Open browser and sign in")
        picture("browser-request")

        // No screen lock: the phone refuses before anything is asked of the computer.
        reveal(SIGN_IN).tapWhenStill()
        seeText("Set a passcode on this phone or tablet before you take control of a task's browser.")
        val refused = browserState()
        assertEquals("$refused", 0, takes(refused))
        assertFalse("$refused", refused.getBoolean("held"))

        setScreenLock()
        waitUntilEnabled(By.res(SIGN_IN), "Open browser and sign in")
        reveal(SIGN_IN).tapWhenStill()
        answerScreenLock()
        requireVisible(PAGE, "the task's page", 40_000)
        requireVisible(By.res("browser-return"), "Return control")
        requireVisible(By.res("browser-hidden"), "that the crewmate cannot see the page")

        // Held, the page has this phone's room, so a place on the page is that place on the picture.
        var laidOut = page("laid out for this phone") { fits(it) }
        CardNodes.awaitSettled()
        picture("browser-held")
        night(true)
        requireVisible(PAGE, "the page under the dark look")
        CardNodes.awaitSettled()
        picture("browser-held-dark")
        night(false)
        requireVisible(PAGE, "the page back under the light look")
        requireVisible(By.res("browser-return"), "Return control after a new look")
        laidOut = page("laid out for this phone after a new look") { fits(it) }

        // The email comes from a keyboard's keys, the password as the on-screen keyboard commits a word.
        tapOnPage("email", laidOut)
        eventually("The keyboard never came for the email") { imeUp() }
        picture("browser-keyboard")
        type(request.getString("email"))
        typed(request.getString("email"))
        tap(By.res("browser-keyboard"))
        eventually("The keyboard stayed") { !imeUp() }
        tapOnPage("password", laidOut)
        eventually("The keyboard never came for the password") { imeUp() }
        commit(request.getString("password"))
        typed(request.getString("password"))
        device.executeShellCommand("input keyevent 66")
        val asksCode = page("the code's page") { it.optString("path") == "/code" && box("code", it) != null }
        tapOnPage("code", asksCode)
        eventually("The keyboard never came for the code") { imeUp() }
        type(request.getString("code"))
        typed(request.getString("code"))
        picture("browser-code")
        device.executeShellCommand("input keyevent 66")
        page("the account's page") { it.optString("path") == "/account" }
        val heard = browserState().getJSONObject("signedIn")
        for (word in listOf("email", "password", "code")) assertTrue("The site was given the right $word: $heard", heard.getBoolean(word))
        assertEquals("One sign-in reached the site", 1, heard.getInt("tries"))
        eventually("No field, and the keyboard stayed") { !imeUp() }

        // One finger scrolls the page itself.
        CardNodes.awaitSettled()
        val shown = bounds()
        device.drag(shown.centerX(), shown.top + shown.height() * 3 / 4, shown.centerX(), shown.top + shown.height() / 4, 30)
        page("scrolled") { it.optDouble("scrolled", 0.0) > 100 }
        picture("browser-signed-in")

        // A typed address: by the site's name on a phone, by Ctrl L with a tablet's keyboard.
        if (tablet()) device.executeShellCommand("input keycombination 113 40") else tap(By.res("browser-site"))
        val address = requireVisible(By.res("browser-address"), "the address field")
        CardNodes.awaitSettled()
        address.text = address.text.orEmpty() + "?berths=3"
        eventually("The address never read what was typed") { device.findObject(By.res("browser-address"))?.text?.endsWith("?berths=3") == true }
        device.executeShellCommand("input keyevent 66")
        page("the typed address") { it.optString("search") == "?berths=3" }

        // The recent apps' picture holds no page; nothing is sent to an app that is away, and control stays.
        device.pressHome()
        waitForStop()
        val away = browserState { it.getInt("photographed") == 0 }
        assertEquals("$away", 0, away.getInt("photographed"))
        assertTrue("$away", away.getBoolean("held"))
        device.pressRecentApps()
        CardNodes.awaitSettled()
        picture("browser-app-switcher")
        device.pressHome()
        bringBack()
        requireVisible(PAGE, "the page once the app is back", 30_000)
        val watched = browserState { it.getInt("photographed") == 1 }
        assertEquals("$watched", 1, watched.getInt("photographed"))

        // Return control asks what later tasks may do with the sign-in, then the request's card goes and one wake comes.
        tap(By.res("browser-return"))
        requireVisible(By.res("browser-rule"), "what later tasks may do with the sign-in")
        CardNodes.awaitSettled()
        picture("browser-return")
        tap(By.res("browser-rule-ask"))
        tap(By.res("browser-return-confirm"))
        if (!waitForGone(PAGE, 20_000)) fail("The page stayed after Return control\n${dump()}")
        val returned = browserState(30_000) { it.getInt("wakes") == 1 }
        assertEquals("$returned", 1, returned.getInt("wakes"))
        assertFalse("$returned", returned.getBoolean("held"))
        assertFalse("The request's card goes with Return control: $returned", returned.getBoolean("request"))

        // The crewmate's own card shows its page: watched at the size the crewmate works at.
        showDrawnCard(back)
        onCard(back, "card-browser")
        picture("browser-card-button")
        reveal("card-browser").tapWhenStill()
        requireVisible(By.res("browser-take"), "Take control", 20_000)
        page("the crewmate's own size") { it.optInt("width") == 1280 && it.optInt("height") == 800 }
        CardNodes.awaitSettled()
        picture("browser-watching")

        // Each take asks again: a question backed out of takes nothing.
        val before = takes(browserState())
        tap(By.res("browser-take"))
        cancelScreenLock()
        seeText("Not confirmed. The browser stays as it was.")
        val kept = browserState()
        assertEquals("$kept", before, takes(kept))
        assertFalse("$kept", kept.getBoolean("held"))
        tap(By.res("browser-close"))
        if (!waitForGone(PAGE, 10_000)) fail("The page stayed after Close\n${dump()}")

        // The task's record has the page too, from its Browser tab.
        onCard(back, "card-task-key").tapWhenStill()
        tap(By.res("record-tab-browser"))
        requireVisible(By.res("browser-tab-page"), "the page on the record's Browser tab", 20_000)
        CardNodes.awaitSettled()
        picture("browser-record-tab")

        // A computer without this change says what to update, in the page's place.
        home("browser-older-home")
        seeText("Update Infinitary on Test Mac mini to show this task's browser here.", 40_000)
        picture("browser-older-computer")
    }

    private fun browserState(): JSONObject = home("browser-state", method = "GET")

    /** The browser's state once `until` holds, or its last answer. */
    private fun browserState(timeout: Long = 20_000, until: (JSONObject) -> Boolean): JSONObject {
        var last = JSONObject()
        CardNodes.waitUntil(timeout, POLL_MS) { last = browserState(); until(last) }
        return last
    }

    private fun page(what: String, until: (JSONObject) -> Boolean): JSONObject {
        val state = browserState { it.optJSONObject("page")?.let(until) == true }
        val page = state.optJSONObject("page")
        if (page == null || !until(page)) fail("The page never read as $what: $state\n${dump()}")
        return page!!
    }

    /** The asks that take a page: a card's press and Take control. */
    private fun takes(state: JSONObject): Int = state.getJSONArray("calls").strings().count { it == "inf:cards:act" || it == "inf:browser:take" }

    private fun bounds(): Rect = placeOf(PAGE) ?: throw AssertionError("The page is off the screen\n${dump()}")

    private val density: Float get() = instrumentation.targetContext.resources.displayMetrics.density

    private fun tablet(): Boolean = instrumentation.targetContext.resources.configuration.smallestScreenWidthDp >= 600

    private fun fits(page: JSONObject): Boolean {
        val shown = placeOf(PAGE) ?: return false
        return abs(page.getInt("width") - shown.width() / density) <= 1 && abs(page.getInt("height") - shown.height() / density) <= 1
    }

    private fun box(id: String, page: JSONObject): Point? {
        val box = page.getJSONObject("boxes").optJSONObject(id) ?: return null
        val shown = placeOf(PAGE) ?: return null
        return Point(shown.left + (box.getDouble("x") * density).toInt(), shown.top + (box.getDouble("y") * density).toInt())
    }

    /** A finger on the picture where the page's own control stands. */
    private fun tapOnPage(id: String, reading: JSONObject) {
        CardNodes.awaitSettled()
        val at = box(id, reading) ?: throw AssertionError("$id is not on the page: $reading")
        check(device.tapWhenStill(at.x, at.y)) { "The tap on $id was not sent" }
        page("focused on $id") { it.optString("focus") == id }
    }

    /** Words by a keyboard's own keys. */
    private fun type(words: String) { device.executeShellCommand("input text $words") }

    /** Words as an on-screen keyboard hands them over: committed whole through the page view's own input connection. */
    private fun commit(words: String) {
        var took = false
        instrumentation.runOnMainSync {
            val field = WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull { root: View ->
                root.findFocus()?.takeIf { root.hasWindowFocus() && it.onCheckIsTextEditor() }
            }
            took = field?.onCreateInputConnection(EditorInfo())?.commitText(words, 1) == true
        }
        assertTrue("No field took the keyboard's words\n${dump()}", took)
    }

    private fun typed(words: String) { page("holding ${words.length} characters") { it.optInt("typed") == words.length } }

    private companion object {
        val PAGE = By.res("browser-page")
        const val SIGN_IN = "card-action-sign-in"
        const val POLL_MS = 250L
    }
}

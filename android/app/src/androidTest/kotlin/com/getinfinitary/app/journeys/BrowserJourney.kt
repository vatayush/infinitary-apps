package com.getinfinitary.app.journeys

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BrowserJourney : SecretsJourney() {
    @Test fun signInFromTheTasksBrowser() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val title = home("browser-request").getString("title")
        showDrawnCard(title)
        onCard(title, "card-action-sign-in")
        waitUntilEnabled(By.res("card-action-sign-in"), "Open browser and sign in")
        picture("before-request")
        onCard(title, "card-task-key").tapWhenStill()
        requireVisible(By.res("record-tabs"), "the record's tabs")
        SystemClock.sleep(1_000)
        picture("before-record")
    }
}

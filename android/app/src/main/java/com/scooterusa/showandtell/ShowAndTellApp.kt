/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import android.app.Application

class ShowAndTellApp : Application() {
    lateinit var controller: ShareController
        private set

    override fun onCreate() {
        super.onCreate()
        // The toolkit is started from MainActivity, only after the Bluetooth permission is granted.
        controller = ShareController(this)
    }
}

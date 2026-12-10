/*
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
package com.scooterusa.showandtell

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build

/** Sends call audio through the glasses when they are connected as a Bluetooth headset. */
object AudioRouting {
    /** Returns true when a Bluetooth headset (the glasses) was selected. */
    @Suppress("DEPRECATION")
    fun routeToBluetooth(context: Context): Boolean {
        val am = context.getSystemService(AudioManager::class.java) ?: return false
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val device = am.availableCommunicationDevices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
            }
            device != null && am.setCommunicationDevice(device)
        } else {
            am.startBluetoothSco()
            am.isBluetoothScoOn = true
            true
        }
    }

    @Suppress("DEPRECATION")
    fun reset(context: Context) {
        val am = context.getSystemService(AudioManager::class.java) ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.clearCommunicationDevice()
        } else {
            am.stopBluetoothSco()
            am.isBluetoothScoOn = false
        }
        am.mode = AudioManager.MODE_NORMAL
    }
}

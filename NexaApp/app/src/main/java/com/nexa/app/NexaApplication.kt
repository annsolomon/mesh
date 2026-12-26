package com.nexa.app

import android.app.Application
import com.nexa.app.di.ServiceLocator

class NexaApplication : Application() {
    lateinit var serviceLocator: ServiceLocator
        private set

    override fun onCreate() {
        super.onCreate()
        serviceLocator = ServiceLocator.getInstance(this)
        serviceLocator.startCloud()
    }
}

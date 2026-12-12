package com.zidhuxd.medialicker

import android.app.Application

class App : Application() {
    lateinit var server: LocalServer
        private set

    override fun onCreate() {
        super.onCreate()
        Engine.init(this)
        Jobs.init(this)
        server = LocalServer(this).also { it.start() }
    }
}

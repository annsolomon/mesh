package com.nexa.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.nexa.app.network.nearby.MeshPermissions
import com.nexa.app.presentation.NexaRoot
import com.nexa.app.presentation.theme.NexaTheme

/**
 * Nearby permissions are needed only for the local mesh (see MeshPermissions for the exact set per
 * Android version). If they are denied the app still works online; the Mesh screen offers to ask again.
 */
class MainActivity : ComponentActivity() {

    private val locator by lazy { (application as NexaApplication).serviceLocator }

    private val requestPermissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        // Only the required set matters; optional ones (e.g. precise location on Android 13+) never block the mesh.
        if (MeshPermissions.missing(this).isEmpty()) locator.restartNetworking()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        if (MeshPermissions.missing(this).isEmpty()) locator.startNetworking()
        else requestPermissions.launch(MeshPermissions.toRequest())

        setContent {
            NexaTheme {
                NexaRoot(locator = locator, onRequestPermissions = {
                    if (MeshPermissions.missing(this).isEmpty()) locator.restartNetworking()
                    else requestPermissions.launch(MeshPermissions.toRequest())
                })
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Permissions may have been granted in system settings while we were away.
        if (MeshPermissions.missing(this).isEmpty()) locator.startNetworking()
        locator.requestSync()
    }

    override fun onDestroy() {
        super.onDestroy()
        if (isFinishing) locator.stopNetworking()
    }
}

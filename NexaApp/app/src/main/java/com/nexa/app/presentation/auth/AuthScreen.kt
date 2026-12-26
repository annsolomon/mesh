package com.nexa.app.presentation.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.NexaMark
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

class AuthViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val busy = MutableStateFlow(false)
    /** null = not checked yet · "" = connected · anything else = what is wrong */
    val server = MutableStateFlow<String?>(null)

    /** Loads the sample data that ships with the app, so NEXA can be shown with no server. */
    fun loadDemo(then: () -> Unit) = launchSafe {
        val added = com.nexa.app.data.local.DemoData.seed(locator.database, locator.identity.deviceId)
        locator.session.setDemoData(true)
        locator.session.continueOffline()
        say(if (added > 0) "Sample neighbourhood loaded on this phone — no server needed." else "Sample data is already on this phone.")
        then()
    }

    fun checkServer(url: String? = null) = launchSafe {
        if (url != null && url.isNotBlank()) locator.session.apiBaseUrl = url.trim()
        server.value = null
        server.value = locator.api.checkServer() ?: ""
    }

    /** Before signing in or up, make sure the server is there, so errors say what is actually wrong. */
    private suspend fun reachable(): Boolean {
        val problem = locator.api.checkServer()
        server.value = problem ?: ""
        if (problem != null) say(problem)
        return problem == null
    }

    fun login(login: String, password: String) = launchSafe({ busy.value = false }) {
        busy.value = true
        if (!reachable()) { busy.value = false; return@launchSafe }
        locator.cloud.login(login, password)
        busy.value = false
        locator.requestSync()
    }

    fun register(handle: String, name: String, email: String, password: String) = launchSafe({ busy.value = false }) {
        busy.value = true
        if (!reachable()) { busy.value = false; return@launchSafe }
        locator.cloud.register(handle, name, email, password)
        busy.value = false
        locator.requestSync()
    }
}

@Composable
fun AuthScreen(onOpenSettings: () -> Unit, onOffline: () -> Unit) {
    val locator = LocalLocator.current
    val vm: AuthViewModel = viewModel { AuthViewModel(locator) }
    Messages(vm)
    val busy by vm.busy.collectAsState()
    val serverState by vm.server.collectAsState()
    var serverUrl by remember { mutableStateOf(locator.session.apiBaseUrl) }
    LaunchedEffect(Unit) { vm.checkServer() }
    var signUp by remember { mutableStateOf(false) }
    var login by remember { mutableStateOf("") }
    var handle by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    Column(
        Modifier.fillMaxSize().statusBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 28.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        NexaMark(44.dp)
        Spacer(Modifier.height(24.dp))
        Text(if (signUp) "Join NEXA" else "Every voice\ncounts once.", style = MaterialTheme.typography.displaySmall)
        Text(
            "A social network that works without the Internet — and makes sure issues people raise reach someone who can act.",
            style = MaterialTheme.typography.bodyLarge, color = Nx.Muted,
        )
        Spacer(Modifier.height(8.dp))
        if (signUp) {
            OutlinedTextField(name, { name = it.take(50) }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(
                handle, { handle = it.lowercase().filter { c -> c.isLetterOrDigit() || c == '_' }.take(20) },
                label = { Text("Handle") }, prefix = { Text("@") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedTextField(
            login, { login = it.trim() }, label = { Text(if (signUp) "Email" else "Email or handle") }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            password, { password = it }, label = { Text("Password") }, singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            supportingText = if (signUp) ({ Text("At least 8 characters") }) else null,
            modifier = Modifier.fillMaxWidth(),
        )
        val valid = if (signUp) handle.length >= 3 && name.isNotBlank() && login.contains('@') && password.length >= 8
        else login.length >= 3 && password.isNotEmpty()
        PillButton(
            when { busy -> "Please wait…"; signUp -> "Create account"; else -> "Sign in" },
            modifier = Modifier.fillMaxWidth(), enabled = valid && !busy,
        ) {
            if (signUp) vm.register(handle, name, login, password) else vm.login(login, password)
        }
        TextButton(onClick = { signUp = !signUp }, modifier = Modifier.fillMaxWidth()) {
            Text(if (signUp) "Already have an account? Sign in" else "New here? Create an account", color = Nx.Violet)
        }
        PillButton("Explore with sample data (no server)", modifier = Modifier.fillMaxWidth(), filled = false) { vm.loadDemo(onOffline) }
        Text(
            "Loads a sample neighbourhood on this phone: posts, problems and messages that arrived over the mesh. Nothing is uploaded.",
            style = MaterialTheme.typography.bodySmall, color = Nx.Muted,
        )
        PillButton("Continue offline (mesh only)", modifier = Modifier.fillMaxWidth(), filled = false, onClick = onOffline)
        Text(
            "Offline mode still lets you post to and read from phones nearby over Bluetooth / Wi-Fi Direct. Sign in later to upload.",
            style = MaterialTheme.typography.bodySmall, color = Nx.Muted,
        )
        Spacer(Modifier.height(8.dp))
        Text("Server", style = MaterialTheme.typography.titleSmall)
        OutlinedTextField(
            serverUrl, { serverUrl = it.trim() }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            supportingText = {
                Text(
                    when (serverState) {
                        null -> "Checking…"
                        "" -> "Connected to NEXA"
                        else -> serverState ?: ""
                    },
                    color = if (serverState == "") Nx.Ok else if (serverState == null) Nx.Muted else Nx.Warn,
                )
            },
        )
        PillButton("Check and save server", modifier = Modifier.fillMaxWidth(), filled = false) { vm.checkServer(serverUrl) }
        if (serverState == "") {
            Text("Try a demo account", style = MaterialTheme.typography.titleSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("maya", "tony", "anna").forEach { demo ->
                    PillButton("@$demo", filled = false, enabled = !busy) { vm.login(demo, "nexa-demo-123") }
                }
            }
            Text("Demo accounts come with posts, reports, surveys and notifications.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
        }
        TextButton(onClick = onOpenSettings) { Text("More settings", color = Nx.Muted, style = MaterialTheme.typography.bodySmall) }
    }
}

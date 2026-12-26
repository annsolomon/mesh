package com.nexa.app.presentation.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.BuildConfig
import com.nexa.app.data.remote.ApplyReq
import com.nexa.app.data.remote.MeDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.intelligence.Lens
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.SectionTitle
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

class SettingsViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val me = MutableStateFlow<MeDto?>(null)

    fun load() {
        if (!locator.session.isSignedIn) return
        launchSafe { me.value = locator.cloud.me() }
    }

    fun saveServer(url: String) {
        val clean = url.trim().trimEnd('/')
        if (!(clean.startsWith("http://") || clean.startsWith("https://"))) { say("Server address must start with http:// or https://"); return }
        locator.session.apiBaseUrl = clean
        say("Server set to $clean")
        load()
    }

    fun saveProfile(name: String, bio: String) = launchSafe {
        locator.cloud.updateProfile(name.trim(), bio.trim())
        say("Profile updated")
        load()
    }

    fun loadDemo() = launchSafe {
        val added = com.nexa.app.data.local.DemoData.seed(locator.database, locator.identity.deviceId)
        locator.session.setDemoData(true)
        say(if (added > 0) "Sample neighbourhood loaded ($added posts)." else "Sample data is already on this phone.")
    }

    fun removeDemo() = launchSafe {
        val gone = com.nexa.app.data.local.DemoData.clear(locator.database)
        locator.session.setDemoData(false)
        say("Removed $gone sample post${if (gone == 1) "" else "s"}.")
    }

    fun apply(name: String, industry: String, area: String, description: String, website: String, kind: String, handle: String) = launchSafe {
        locator.cloud.applyForVerification(
            ApplyReq(name.trim(), industry, description.trim(), area.trim(), website.trim(), kind = kind, handle = handle.trim().lowercase().ifBlank { null }),
        )
        say("Application sent. An admin will review it.")
        load()
    }

    fun signOut() = launchSafe {
        locator.cloud.signOut()
        say("Signed out. Posts on this phone stay here.")
    }
}

@Composable
fun SettingsScreen(onBack: () -> Unit, onSignIn: () -> Unit) {
    val locator = LocalLocator.current
    val vm: SettingsViewModel = viewModel { SettingsViewModel(locator) }
    Messages(vm)
    val user by locator.session.user.collectAsState()
    val demoData by locator.session.demoData.collectAsState()
    val me by vm.me.collectAsState()
    LaunchedEffect(user?.id) { vm.load() }
    var server by remember { mutableStateOf(locator.session.apiBaseUrl) }
    var name by remember(user?.id) { mutableStateOf(user?.name ?: "") }
    var bio by remember(user?.id) { mutableStateOf(user?.bio ?: "") }
    var orgName by remember { mutableStateOf("") }
    var industry by remember { mutableStateOf("INFRASTRUCTURE") }
    var area by remember { mutableStateOf("") }
    var about by remember { mutableStateOf("") }
    var website by remember { mutableStateOf("") }
    var accountKind by remember { mutableStateOf("ORGANIZATION") }
    var tagHandle by remember { mutableStateOf("") }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Settings") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 32.dp)) {
            SectionTitle("Account")
            Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                val u = user
                if (u == null) {
                    Text("Not signed in. The mesh works without an account; sign in to publish to everyone and track reports.", color = Nx.Muted)
                    PillButton("Sign in or create account", modifier = Modifier.fillMaxWidth(), onClick = onSignIn)
                } else {
                    Text("@${u.handle}" + (me?.email?.let { " · $it" } ?: ""), color = Nx.Muted)
                    OutlinedTextField(name, { name = it.take(50) }, label = { Text("Display name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(bio, { bio = it.take(160) }, label = { Text("Bio") }, modifier = Modifier.fillMaxWidth())
                    PillButton("Save profile", enabled = name.isNotBlank()) { vm.saveProfile(name, bio) }
                }
            }
            Line()

            if (user != null) {
                SectionTitle("Verified organisation")
                Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    val entity = me?.entity
                    val app = me?.application
                    when {
                        entity != null && entity.status == "VERIFIED" -> {
                            Tag("VERIFIED", Nx.Violet, Nx.VioletSoft)
                            Text("${entity.name} · ${pretty(entity.industry)}", style = MaterialTheme.typography.titleSmall)
                            Text(
                                "Manage routed cases, respond publicly, approve AI recommendations and connect your organisation's AI agent in the web console.",
                                color = Nx.Muted, style = MaterialTheme.typography.bodySmall,
                            )
                            Text("${locator.session.apiBaseUrl}/console/", color = Nx.Violet, style = MaterialTheme.typography.bodySmall)
                        }
                        app != null && app.status == "PENDING" -> {
                            Tag("UNDER REVIEW", Nx.Warn, Nx.Warn.copy(alpha = 0.14f))
                            Text("${app.name} · ${pretty(app.industry)}", style = MaterialTheme.typography.titleSmall)
                            Text("An admin is reviewing this application.", color = Nx.Muted)
                        }
                        else -> {
                            if (app != null && app.status == "REJECTED") Text("Previous application was not approved: ${app.reviewNote}", color = Nx.Warn, style = MaterialTheme.typography.bodySmall)
                            Text("Represent a company, NGO, government office or are you a public representative? Apply for a verified account with its own Industry AI.", color = Nx.Muted)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                ACCOUNT_KINDS.forEach { (k, label) -> FilterChip(selected = k == accountKind, onClick = { accountKind = k }, label = { Text(label) }) }
                            }
                            OutlinedTextField(orgName, { orgName = it.take(80) }, label = { Text("Account name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(
                                tagHandle, { v -> tagHandle = v.filter { it.isLetterOrDigit() || it == '_' }.take(20) },
                                label = { Text("Tag handle, e.g. ward12 (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                            )
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Lens.INDUSTRIES.forEach { i -> FilterChip(selected = i == industry, onClick = { industry = i }, label = { Text(pretty(i)) }) }
                            }
                            OutlinedTextField(area, { area = it.take(120) }, label = { Text("Service area") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(about, { about = it.take(500) }, label = { Text("What you do") }, modifier = Modifier.fillMaxWidth())
                            OutlinedTextField(
                                website, { website = it.take(200) }, label = { Text("Website (optional)") }, singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth(),
                            )
                            PillButton("Apply for verification", enabled = orgName.trim().length >= 2) { vm.apply(orgName, industry, area, about, website, accountKind, tagHandle) }
                        }
                    }
                }
                Line()
            }

            SectionTitle("Server")
            Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "Emulator: http://10.0.2.2:8080 · Codespaces: the forwarded https URL of port 8080 (set its visibility to Public).",
                    color = Nx.Muted, style = MaterialTheme.typography.bodySmall,
                )
                OutlinedTextField(
                    server, { server = it }, label = { Text("NEXA server URL") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth(),
                )
                PillButton("Save server", filled = false) { vm.saveServer(server) }
            }
            Line()

            SectionTitle("Sample data")
            Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (demoData) "A sample neighbourhood is loaded on this phone. It never uploads, and it shows what NEXA looks like with no server."
                    else "Load a sample neighbourhood on this phone — posts, problems and messages that arrived over the mesh — to show NEXA without a server.",
                    color = Nx.Muted, style = MaterialTheme.typography.bodyMedium,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PillButton(if (demoData) "Reload sample data" else "Load sample data", filled = false) { vm.loadDemo() }
                    if (demoData) PillButton("Remove sample data", filled = false) { vm.removeDemo() }
                }
            }
            Line()

            SectionTitle("How NEXA treats you")
            Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf(
                    "Your feed isn't ranked by likes. Posts describing real problems are lifted by severity, not popularity.",
                    "A post only becomes a report when you confirm it.",
                    "Organisations and AI never see who reported something.",
                    "AI can analyse and suggest. A person always approves before anything happens.",
                    "Mesh delivery is best-effort and not an emergency service. Call 112 in an emergency.",
                ).forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium) }
            }
            if (user != null) {
                Line()
                PillButton("Sign out", modifier = Modifier.padding(16.dp).fillMaxWidth(), filled = false) { vm.signOut() }
            }
            Text("NEXA ${BuildConfig.VERSION_NAME} · Lens ${com.nexa.app.intelligence.LensLexicon.VERSION}", color = Nx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
        }
    }
}

private val ACCOUNT_KINDS = listOf(
    "COMPANY" to "Company",
    "NGO" to "NGO",
    "GOVERNMENT" to "Government office",
    "REPRESENTATIVE" to "Public representative",
    "ORGANIZATION" to "Other organisation",
)
